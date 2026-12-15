// Antispam dos formulários públicos (15/12/2026). Dois pedidos de spam (um com texto em russo e HTML, outro só com um link)
// entraram pelo /contato e foram parar na fila do Comercial. O site não é invadido por isso: é formulário aberto, como todo
// formulário aberto. Sem serviço de terceiros (a CSP do site é fechada), em três camadas:
//   1. ficha assinada de preenchimento: o formulário nasce com um carimbo de hora assinado (HMAC com o segredo do site); um
//      envio sem ele, adulterado, velho demais ou rápido demais (mais rápido que uma pessoa) não passa;
//   2. conteúdo que uma pessoa que pede orçamento no Brasil não escreve: HTML, alfabeto que não é o nosso, enxurrada de
//      links. Isso é descartado em silêncio (o robô acha que deu certo e não muda de tática; nada é gravado nem avisado);
//   3. casos duvidosos (mensagem que é só um link, nome repetido com link) recebem erro visível, com o texto preservado:
//      quem é gente corrige e reenvia, e nenhum pedido legítimo se perde.
// Funções puras: sem banco nem relógio global, para testar sem DATABASE_URL.
import crypto from 'node:crypto';

/** Escopo da ficha do /contato: o servidor a entrega nas páginas (src/server.ts) e a rota a confere (src/routes/forms.ts). */
export const ESCOPO_FICHA_CONTATO = 'contato';
export const ESPERA_MINIMA_S = 3;
export const VALIDADE_MAXIMA_S = 24 * 3600;

const assinar = (segredo: string, escopo: string, ts: string) =>
  crypto.createHmac('sha256', segredo).update(`${escopo}.${ts}`).digest('hex').slice(0, 32);

/** Ficha do formulário: "<hora em segundos, base 36>.<assinatura>". */
export function emitirFicha(segredo: string, escopo: string, agoraMs = Date.now()) {
  const ts = Math.floor(agoraMs / 1000).toString(36);
  return `${ts}.${assinar(segredo, escopo, ts)}`;
}

export type SituacaoFicha = 'ok' | 'ausente' | 'invalida' | 'rapida' | 'expirada';

export function conferirFicha(segredo: string, escopo: string, ficha: unknown, agoraMs = Date.now()): SituacaoFicha {
  if (typeof ficha !== 'string' || ficha.trim() === '') return 'ausente';
  const [ts, assinatura, resto] = ficha.trim().split('.');
  if (resto !== undefined || !ts || !assinatura || !/^[0-9a-z]{1,12}$/.test(ts) || !/^[0-9a-f]{32}$/.test(assinatura)) return 'invalida';
  const esperado = Buffer.from(assinar(segredo, escopo, ts));
  const recebido = Buffer.from(assinatura);
  if (esperado.length !== recebido.length || !crypto.timingSafeEqual(esperado, recebido)) return 'invalida';
  const idade = Math.floor(agoraMs / 1000) - parseInt(ts, 36);
  if (idade < ESPERA_MINIMA_S) return 'rapida';
  if (idade > VALIDADE_MAXIMA_S) return 'expirada';
  return 'ok';
}

// alfabetos que não são o latino (nem o grego, que aparece em fórmula de engenharia)
const NAO_LATINO = /[\p{Script=Cyrillic}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Arabic}\p{Script=Thai}\p{Script=Hebrew}\p{Script=Devanagari}]/gu;
const LETRA = /\p{L}/gu;
const TAG_HTML = /<\s*\/?\s*(?:a|script|img|iframe|b|i|u|p|div|span|br|font|table|style|link|meta|form|input|button|svg|object|embed)\b[^>]*>|href\s*=|\[url\s*=|\[\/url\]/i;
const LINK = /(?:https?:\/\/|ftp:\/\/|www\.)[^\s<>"']+/gi;

const semAcento = (t: string) => t.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();

export type CamposContato = { nome: string; sobrenome: string; empresa: string; assunto: string; mensagem: string };

export type Veredito =
  | { acao: 'aceitar' }
  /** descartar em silêncio: o visitante vê a mesma página de sucesso */
  | { acao: 'descartar'; motivo: string }
  /** recusar com erro visível e o texto preservado */
  | { acao: 'recusar'; motivo: string; erro: string };

/** Avalia o conteúdo do /contato (a ficha é conferida à parte). */
export function avaliarContato(c: CamposContato): Veredito {
  const todo = [c.nome, c.sobrenome, c.empresa, c.assunto, c.mensagem].join(' ');

  if (TAG_HTML.test(todo)) return { acao: 'descartar', motivo: 'html' };

  const letras = todo.match(LETRA)?.length ?? 0;
  const estrangeiras = todo.match(NAO_LATINO)?.length ?? 0;
  if (estrangeiras >= 5 && estrangeiras / Math.max(letras, 1) >= 0.3) return { acao: 'descartar', motivo: 'alfabeto' };

  const links = c.mensagem.match(LINK) ?? [];
  if (links.length >= 3) return { acao: 'descartar', motivo: 'muitos_links' };

  const resto = c.mensagem.replace(LINK, ' ').replace(/[\s\p{P}\p{S}]+/gu, ' ').trim();
  if (links.length >= 1 && resto.length < 8) {
    return { acao: 'recusar', motivo: 'so_link', erro: 'Conte em palavras o que você precisa. Só o endereço de um site não permite que a equipe responda.' };
  }

  const repetido = semAcento(c.nome).length >= 3 && semAcento(c.nome) === semAcento(c.sobrenome);
  if (repetido && (links.length >= 1 || c.assunto.match(LINK))) {
    return { acao: 'recusar', motivo: 'nome_repetido', erro: 'Confira seu nome e sobrenome: eles estão iguais.' };
  }
  return { acao: 'aceitar' };
}
