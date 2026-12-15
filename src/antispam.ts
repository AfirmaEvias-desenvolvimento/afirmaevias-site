// Antispam dos formulários públicos (15/12/2026). Dois pedidos de spam (um com texto em russo e HTML, outro só com um link)
// entraram pelo /contato e foram parar na fila do Comercial. O site não é invadido por isso: é formulário aberto, como todo
// formulário aberto. Sem serviço de terceiros (a CSP do site é fechada), em quatro camadas:
//   1. ficha assinada de preenchimento: o formulário nasce com um carimbo de hora assinado (HMAC com o segredo do site); um
//      envio sem ele, adulterado, velho demais ou rápido demais (mais rápido que uma pessoa) não passa;
//   2. conteúdo que uma pessoa que pede orçamento no Brasil não escreve: HTML, alfabeto que não é o nosso, enxurrada de
//      links. Isso é descartado em silêncio (o robô acha que deu certo e não muda de tática; nada é gravado nem avisado);
//   3. casos duvidosos (mensagem que é só um link, link no assunto) recebem erro visível, com o texto preservado:
//      quem é gente corrige e reenvia, e nenhum pedido legítimo se perde;
//   4. cota por IP de envios aceitos (5 por hora, 20 por dia), com aviso visível e os canais diretos da empresa. Fica na
//      memória do processo (o site roda com 1 réplica; com mais de uma a cota vale por réplica).
// Funções puras (a cota guarda só contagem em memória): sem banco nem relógio global, para testar sem DATABASE_URL.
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

export type CamposContato = { nome: string; sobrenome: string; empresa: string; assunto: string; mensagem: string; telefone?: string; cnpj?: string };

export type Veredito =
  | { acao: 'aceitar' }
  /** descartar em silêncio: o visitante vê a mesma página de sucesso */
  | { acao: 'descartar'; motivo: string }
  /** recusar com erro visível e o texto preservado */
  | { acao: 'recusar'; motivo: string; erro: string };

/** Até 2 links no pedido passam (o site da empresa, mais uma pasta ou edital); 3 ou mais é enxurrada de robô. */
export const MAX_LINKS = 2;

/** Avalia o conteúdo do /contato (a ficha é conferida à parte). */
export function avaliarContato(c: CamposContato): Veredito {
  const curtos = [c.nome, c.sobrenome, c.empresa, c.telefone ?? '', c.cnpj ?? ''].join(' ');
  const todo = [curtos, c.assunto, c.mensagem].join(' ');

  if (TAG_HTML.test(todo)) return { acao: 'descartar', motivo: 'html' };

  const letras = todo.match(LETRA)?.length ?? 0;
  const estrangeiras = todo.match(NAO_LATINO)?.length ?? 0;
  if (estrangeiras >= 5 && estrangeiras / Math.max(letras, 1) >= 0.3) return { acao: 'descartar', motivo: 'alfabeto' };
  // campo a campo: um nome ou uma empresa em outro alfabeto não se dilui no resto do texto em português
  for (const campo of [c.nome, c.sobrenome, c.empresa, c.assunto, c.mensagem]) {
    const l = campo.match(LETRA)?.length ?? 0;
    const e = campo.match(NAO_LATINO)?.length ?? 0;
    if (e >= 3 && e / Math.max(l, 1) >= 0.5) return { acao: 'descartar', motivo: 'alfabeto' };
  }

  // endereço de site em nome, sobrenome, empresa, telefone ou CNPJ: ninguém se apresenta assim
  if ((curtos.match(LINK) ?? []).length > 0) return { acao: 'descartar', motivo: 'link_em_campo_curto' };

  const links = c.mensagem.match(LINK) ?? [];
  const linksAssunto = c.assunto.match(LINK) ?? [];
  const total = links.length + linksAssunto.length;
  if (total > MAX_LINKS) return { acao: 'descartar', motivo: 'muitos_links' };

  // nome e sobrenome iguais (o robô repete o mesmo nome) junto com link: é o padrão do spam real, descarta em silêncio
  const repetido = semAcento(c.nome).length >= 3 && semAcento(c.nome) === semAcento(c.sobrenome);
  if (repetido && total >= 1) return { acao: 'descartar', motivo: 'nome_repetido_com_link' };

  if (linksAssunto.length >= 1) {
    return { acao: 'recusar', motivo: 'link_no_assunto', erro: 'O assunto é só um título curto. Coloque o endereço do site na mensagem.' };
  }

  const resto = c.mensagem.replace(LINK, ' ').replace(/[\s\p{P}\p{S}]+/gu, ' ').trim();
  if (links.length >= 1 && resto.length < 8) {
    return { acao: 'recusar', motivo: 'so_link', erro: 'Conte em palavras o que você precisa. Só o endereço de um site não permite que a equipe responda.' };
  }
  return { acao: 'aceitar' };
}

// ---------------------------------------------------------------------------------------------------- cota por IP
export const COTA_POR_HORA = 5;
export const COTA_POR_DIA = 20;

/** Cota de envios ACEITOS por IP (não conta erro de preenchimento: quem esquece o aceite não gasta a cota). */
export class CotaDeEnvios {
  private readonly envios = new Map<string, number[]>();
  constructor(private readonly porHora = COTA_POR_HORA, private readonly porDia = COTA_POR_DIA) {}

  private recentes(ip: string, agoraMs: number) {
    const lista = (this.envios.get(ip) ?? []).filter((t) => agoraMs - t < 24 * 3600_000);
    if (lista.length > 0) this.envios.set(ip, lista);
    else this.envios.delete(ip);
    return lista;
  }

  /** true quando este IP ainda pode enviar. */
  permitido(ip: string, agoraMs = Date.now()) {
    const lista = this.recentes(ip, agoraMs);
    return lista.filter((t) => agoraMs - t < 3600_000).length < this.porHora && lista.length < this.porDia;
  }

  registrar(ip: string, agoraMs = Date.now()) {
    this.limpar(agoraMs);
    this.envios.set(ip, [...this.recentes(ip, agoraMs), agoraMs]);
  }

  /** Esquece IPs sem envio nas últimas 24 h, para a memória não crescer. */
  private limpar(agoraMs: number) {
    if (this.envios.size < 500) return;
    for (const ip of [...this.envios.keys()]) this.recentes(ip, agoraMs);
  }
}

export const cotaContato = new CotaDeEnvios();
