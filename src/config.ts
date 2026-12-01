import crypto from 'node:crypto';
import { urlHttps } from './utils.js';

const requerido = (chave: string, padrao?: string) => {
  const valor = process.env[chave] ?? padrao;
  if (!valor) throw new Error(`Variavel de ambiente ausente: ${chave}`);
  return valor;
};

// O Railway injeta RAILWAY_ENVIRONMENT_NAME em todo deploy: serve de sinal de
// producao sem exigir NODE_ENV configurado a mao no painel.
const noRailway = Boolean(process.env.RAILWAY_ENVIRONMENT_NAME ?? process.env.RAILWAY_ENVIRONMENT);
const ambiente = process.env.NODE_ENV ?? (noRailway ? 'production' : 'development');

// Sem SESSION_SECRET o segredo e sorteado a cada boot: as sessoes do painel
// caem a cada redeploy, mas nenhum ambiente assina cookie com valor publicado.
// O sorteio e a opcao menos ruim, nao a correta - por isso o aviso abaixo, para
// a consequencia aparecer no log em vez de virar "o painel me desloga sozinho".
const segredoSessao =
  process.env.SESSION_SECRET ??
  (ambiente === 'production' ? crypto.randomBytes(32).toString('hex') : 'dev-secret-nao-use-em-producao');

if (!process.env.SESSION_SECRET && ambiente === 'production') {
  console.warn(
    '[atencao] SESSION_SECRET nao configurada. Um segredo aleatorio foi gerado para este boot, ' +
      'entao todo mundo que estiver no /admin sera deslogado no proximo deploy. ' +
      'Defina a variavel no painel do Railway: openssl rand -hex 32'
  );
}

/** Origem (esquema + host) do RH público; '' quando desligado ou inválido. */
export function origemRh(valor: string | undefined, emProducao: boolean) {
  const bruto = valor === undefined ? (emProducao ? 'https://rh.afirmaevias.com.br' : '') : valor.trim();
  if (!bruto) return '';
  try {
    const url = new URL(bruto);
    const local = !emProducao && url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname);
    if ((url.protocol !== 'https:' && !local) || url.username || url.password) return '';
    return url.origin;
  } catch {
    return '';
  }
}

export const config = {
  ambiente,
  porta: Number(process.env.PORT ?? 3000),
  databaseUrl: requerido('DATABASE_URL'),
  sessionSecret: segredoSessao,
  siteUrl: process.env.SITE_URL ?? 'https://www.afirmaevias.com.br',
  // Área do cliente: portal do sistema Comercial, onde o cliente se cadastra e
  // faz o pedido. O site só linka; não embute nem compartilha sessão. O
  // endereço vai mudar, então a variável PORTAL_CLIENTE_URL manda: trocar no
  // Railway basta. Variável definida e vazia desliga o link. Só aceita https.
  portalClienteUrl:
    process.env.PORTAL_CLIENTE_URL === undefined
      ? 'https://aevias-comercial-production.up.railway.app/'
      : urlHttps(process.env.PORTAL_CLIENTE_URL),
  // Trabalhe conosco (01/12/2026): endereço público do AEVIAS RH, de onde o site lê as vagas publicadas e as áreas do banco
  // de talentos (GET /api/publico/carreiras, do servidor do site) e para onde o NAVEGADOR do candidato envia a candidatura
  // (POST /api/publico/candidaturas, com CORS no RH só para os endereços do site). Também é a origem do aviso de privacidade
  // dos candidatos (/privacidade/candidatos). RH_PUBLICO_URL manda; ausente, produção usa o domínio próprio do RH e o
  // desenvolvimento fica sem (a página mostra que as vagas estão indisponíveis). Variável definida e vazia desliga. Só https,
  // exceto http://localhost fora de produção (RH local).
  rhPublicoUrl: origemRh(process.env.RH_PUBLICO_URL, ambiente === 'production'),
  admin: {
    email: process.env.ADMIN_EMAIL ?? '',
    senha: process.env.ADMIN_PASSWORD ?? '',
    nome: process.env.ADMIN_NOME ?? 'Administrador'
  },
  // Versão do aviso de privacidade aceito (AAAA-MM-DD, = data de content.ts privacidade.atualizadoEm). Vai como
  // privacy_version no lead do Comercial e na prova de consentimento de cookies.
  versaoPolitica: '2026-12-01',
  uploadMaximoBytes: 5 * 1024 * 1024
};

export const producao = ambiente === 'production';
