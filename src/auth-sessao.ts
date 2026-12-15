// Sessão do painel /admin no modelo "login próprio C14" (BFF): o navegador só guarda um identificador opaco; as chaves de
// acesso e de renovação que o sistema central de contas devolve ficam NO SERVIDOR, cifradas na linha da sessão
// (AES-256-GCM), e só o SHA-256 do identificador vai ao banco. Este módulo é puro (sem banco e sem config) para os testes o
// usarem sem DATABASE_URL.
import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes } from 'node:crypto';

/** O que fica cifrado na linha da sessão: as chaves opacas do sistema central e os vencimentos delas. */
export interface EstadoSessao {
  auth_user_id: string;
  email: string;
  auth_time: string;
  access_key: string;
  access_expires_at: string;
  refresh_key: string;
  session_expires_at: string;
}

/**
 * Chave de cifra das chaves do sistema central: subchave de 32 bytes derivada por HKDF-SHA256 do SESSION_SECRET, com `info`
 * própria desta finalidade (o mesmo segredo não cifra nem assina outra coisa diretamente). Sem SESSION_SECRET o site sorteia
 * um segredo por boot (src/config.ts): as sessões gravadas deixam de decifrar e a pessoa entra de novo, o que é aceitável.
 */
export function subchaveSessao(segredo: string | Buffer): Buffer {
  return Buffer.from(hkdfSync('sha256', Buffer.from(segredo), Buffer.alloc(0), 'site:sessao-auth:v1', 32));
}

export const sha256 = (valor: string): string => createHash('sha256').update(valor).digest('hex');

/** 32 bytes aleatórios (256 bits) em base64url, 43 caracteres: o valor do cookie. No banco fica só o SHA-256. */
export const novoIdSessao = (): string => randomBytes(32).toString('base64url');
export const ID_SESSAO = /^[\w-]{43}$/;

/**
 * Duração máxima da sessão do painel, em segundos (24 h em todo o ecossistema). Vale para o teto (junto com o fim da sessão
 * do sistema central), para o cookie e para a limpeza: um número só, para as regras não divergirem.
 */
export const SESSAO_MAX_S = 24 * 3600;

export function cifrar(chave: Buffer, dados: EstadoSessao): string {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', chave, iv);
  const corpo = Buffer.concat([c.update(JSON.stringify(dados), 'utf8'), c.final()]);
  return [iv, c.getAuthTag(), corpo].map((b) => b.toString('base64url')).join('.');
}

export function decifrar(chave: Buffer, texto: string): EstadoSessao | null {
  try {
    const [iv, tag, corpo] = texto.split('.').map((b) => Buffer.from(b, 'base64url'));
    if (!iv || !tag || !corpo) return null;
    // só a etiqueta de 16 bytes que o cifrar grava (etiqueta curta é recusada)
    const d = createDecipheriv('aes-256-gcm', chave, iv, { authTagLength: 16 });
    d.setAuthTag(tag);
    const estado = JSON.parse(Buffer.concat([d.update(corpo), d.final()]).toString('utf8')) as EstadoSessao;
    return estado && typeof estado.access_key === 'string' && typeof estado.refresh_key === 'string' ? estado : null;
  } catch {
    // chave trocada (novo SESSION_SECRET) ou linha adulterada: a sessão simplesmente deixa de valer
    return null;
  }
}
