// Antispam do /contato (src/antispam.ts) e IP atrás da Cloudflare (src/ip-cliente.ts). Os textos de spam são os dois que
// chegaram ao Comercial em 11 e 15/12/2026 (um em russo com HTML, outro só com um link).
import { test } from 'vitest';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import rateLimit from '@fastify/rate-limit';
import formbody from '@fastify/formbody';
import {
  ESCOPO_FICHA_CONTATO, ESPERA_MINIMA_S, VALIDADE_MAXIMA_S, CotaDeEnvios, avaliarContato, conferirFicha, emitirFicha, type CamposContato
} from './antispam.js';
import { ehIpDaCloudflare, ipDoCliente } from './ip-cliente.js';

const campos = (extra: Partial<CamposContato> = {}): CamposContato => ({
  nome: 'Maria', sobrenome: 'Souza', empresa: 'Construtora Alfa', assunto: 'Ensaios de CAUQ', mensagem: 'Preciso de orçamento de ensaios Marshall para uma obra em Curitiba.', ...extra
});

const SEGREDO = 'segredo-de-teste';
const T0 = Date.UTC(2026, 11, 15, 12, 0, 0);

test('ficha: vale depois da espera mínima e antes do prazo', () => {
  const ficha = emitirFicha(SEGREDO, ESCOPO_FICHA_CONTATO, T0);
  assert.equal(conferirFicha(SEGREDO, ESCOPO_FICHA_CONTATO, ficha, T0 + ESPERA_MINIMA_S * 1000), 'ok');
  assert.equal(conferirFicha(SEGREDO, ESCOPO_FICHA_CONTATO, ficha, T0 + 60_000), 'ok');
  assert.equal(conferirFicha(SEGREDO, ESCOPO_FICHA_CONTATO, ficha, T0 + 1000), 'rapida');
  assert.equal(conferirFicha(SEGREDO, ESCOPO_FICHA_CONTATO, ficha, T0 + (VALIDADE_MAXIMA_S + 5) * 1000), 'expirada');
});

test('ficha: ausente, adulterada, de outro escopo ou de outro segredo não passa', () => {
  const ficha = emitirFicha(SEGREDO, ESCOPO_FICHA_CONTATO, T0);
  const depois = T0 + 60_000;
  for (const vazio of [undefined, null, '', '   ', 42]) assert.equal(conferirFicha(SEGREDO, ESCOPO_FICHA_CONTATO, vazio, depois), 'ausente');
  assert.equal(conferirFicha(SEGREDO, ESCOPO_FICHA_CONTATO, 'abc', depois), 'invalida');
  assert.equal(conferirFicha(SEGREDO, ESCOPO_FICHA_CONTATO, `${ficha}.x`, depois), 'invalida');
  // hora adulterada (para parecer recente) com a assinatura antiga
  const [, assinatura] = ficha.split('.');
  assert.equal(conferirFicha(SEGREDO, ESCOPO_FICHA_CONTATO, `${Math.floor((T0 + 30_000) / 1000).toString(36)}.${assinatura}`, depois), 'invalida');
  assert.equal(conferirFicha(SEGREDO, 'outro', ficha, depois), 'invalida');
  assert.equal(conferirFicha('outro-segredo', ESCOPO_FICHA_CONTATO, ficha, depois), 'invalida');
});

test('contato legítimo passa, inclusive com um link no meio de texto e fórmula em grego', () => {
  assert.deepEqual(avaliarContato(campos()), { acao: 'aceitar' });
  assert.deepEqual(avaliarContato(campos({ mensagem: 'Segue o edital https://www.comprasnet.gov.br/edital-123 para cotarmos os ensaios de sondagem SPT e CBR.' })), { acao: 'aceitar' });
  assert.deepEqual(avaliarContato(campos({ mensagem: 'Preciso verificar o módulo σ e a resistência α do concreto da laje, três corpos de prova.' })), { acao: 'aceitar' });
  assert.deepEqual(avaliarContato(campos({ nome: 'José', sobrenome: 'Conceição', empresa: '', assunto: '' })), { acao: 'aceitar' });
});

test('spam em russo com HTML (15/12) é descartado em silêncio', () => {
  const v = avaliarContato(campos({
    nome: 'Michaelmuh', sobrenome: 'Michaelmuh', empresa: 'Google', assunto: '',
    mensagem: 'В разделе фальшивых рублей на FREE MARKET есть магазин с пятитысячными купюрами. Вся информация в карточке: <a href=https://a.free-market.live/?r=store&id=55>купить</a>'
  }));
  assert.equal(v.acao, 'descartar');
});

test('spam só em russo, sem HTML, também é descartado', () => {
  const v = avaliarContato(campos({ mensagem: 'Заявленное назначение купюр внесение через банкоматы и терминалы, подробности уточняйте у продавца.' }));
  assert.deepEqual(v, { acao: 'descartar', motivo: 'alfabeto' });
});

test('o spam de um link só (11/12: nome repetido, empresa Google) é descartado em silêncio', () => {
  const v = avaliarContato(campos({ nome: 'Jamespeats', sobrenome: 'Jamespeats', empresa: 'Google', assunto: '', mensagem: 'https://jerezlecam.com/' }));
  assert.deepEqual(v, { acao: 'descartar', motivo: 'nome_repetido_com_link' });
});

test('mensagem que é só um link, com nome normal, é recusada com erro visível (pode ser gente)', () => {
  const v = avaliarContato(campos({ assunto: '', mensagem: 'https://www.minhaempresa.com.br/' }));
  assert.equal(v.acao, 'recusar');
  assert.equal(v.acao === 'recusar' && v.motivo, 'so_link');
});

test('links: 1 e 2 passam com texto em volta; 3 ou mais, BBCode e nome repetido com link são descartados', () => {
  assert.deepEqual(avaliarContato(campos({ mensagem: 'Somos a Alfa (http://alfa.com.br) e o edital está em https://gov.br/edital/9, preciso cotar sondagem.' })), { acao: 'aceitar' });
  assert.deepEqual(avaliarContato(campos({ mensagem: 'veja http://a.com e http://b.com e http://c.com agora mesmo' })), { acao: 'descartar', motivo: 'muitos_links' });
  // o limite vale para a soma de assunto e mensagem
  assert.deepEqual(avaliarContato(campos({ assunto: 'http://a.com', mensagem: 'veja http://b.com e http://c.com agora mesmo' })), { acao: 'descartar', motivo: 'muitos_links' });
  assert.equal(avaliarContato(campos({ mensagem: '[url=http://a.com]clique aqui para ver[/url]' })).acao, 'descartar');
  const v = avaliarContato(campos({ nome: 'Ana', sobrenome: 'ANA', mensagem: 'Preciso de orçamento, veja http://obra.com.br para detalhes da obra.' }));
  assert.deepEqual(v, { acao: 'descartar', motivo: 'nome_repetido_com_link' });
  // nome repetido sem link é só um nome esquisito: aceita
  assert.deepEqual(avaliarContato(campos({ nome: 'Ana', sobrenome: 'Ana' })), { acao: 'aceitar' });
});

test('link em nome, sobrenome, empresa, telefone ou CNPJ é descartado; link no assunto é recusado com erro visível', () => {
  for (const campo of ['nome', 'sobrenome', 'empresa', 'telefone', 'cnpj'] as const) {
    assert.deepEqual(avaliarContato(campos({ [campo]: 'visite www.promo-barata.biz' })), { acao: 'descartar', motivo: 'link_em_campo_curto' }, campo);
  }
  const v = avaliarContato(campos({ assunto: 'Veja https://minhaempresa.com.br' }));
  assert.equal(v.acao === 'recusar' && v.motivo, 'link_no_assunto');
});

test('HTML em qualquer campo de texto é descartado, inclusive nome e empresa', () => {
  for (const campo of ['nome', 'sobrenome', 'empresa', 'assunto', 'mensagem'] as const) {
    assert.deepEqual(avaliarContato(campos({ [campo]: 'oi <script>alert(1)</script>' })), { acao: 'descartar', motivo: 'html' }, campo);
  }
  assert.equal(avaliarContato(campos({ mensagem: '<a href="http://x.com">clique</a>' })).acao, 'descartar');
});

test('texto majoritariamente em outro alfabeto (cirílico, chinês, árabe) é descartado em nome, empresa e mensagem', () => {
  assert.equal(avaliarContato(campos({ nome: 'Дмитрий', sobrenome: 'Иванов' })).acao, 'descartar');
  assert.equal(avaliarContato(campos({ empresa: '北京建筑工程有限公司' })).acao, 'descartar');
  assert.equal(avaliarContato(campos({ mensagem: 'مرحبا أحتاج إلى عرض سعر لخدمات الاختبار في موقع البناء' })).acao, 'descartar');
});

test('português legítimo: acentos, til, cedilha, travessão, número, mensagem de 2.000 caracteres', () => {
  const longa = 'Precisamos de orçamento para ensaios de compactação, granulometria e módulo de resiliência da obra da Rodovia PR-151, trecho Ponta Grossa – Castro. '.repeat(14).slice(0, 2000);
  assert.equal(longa.length, 2000);
  assert.deepEqual(avaliarContato(campos({ nome: 'João Antônio', sobrenome: 'D’Ávila Gonçalves', empresa: 'Concreteira São José Ltda.', assunto: 'Cotação de ensaios – 2027', mensagem: longa, telefone: '(41) 99999-0000', cnpj: '12.345.678/0001-90' })), { acao: 'aceitar' });
});

test('cota por IP: 5 por hora e 20 por dia, por IP, e as janelas andam', () => {
  const cota = new CotaDeEnvios();
  const t = Date.UTC(2026, 11, 15, 12, 0, 0);
  for (let i = 0; i < 5; i++) { assert.equal(cota.permitido('1.1.1.1', t + i), true); cota.registrar('1.1.1.1', t + i); }
  assert.equal(cota.permitido('1.1.1.1', t + 10), false);
  assert.equal(cota.permitido('2.2.2.2', t + 10), true, 'outro IP não é afetado');
  assert.equal(cota.permitido('1.1.1.1', t + 3600_000 + 10), true, 'passada 1 hora, volta');
  // 20 no dia: 4 por hora durante 5 horas (nunca 5 na mesma hora) e o 21º do dia é barrado
  const c2 = new CotaDeEnvios();
  for (let h = 0; h < 5; h++) for (let k = 0; k < 4; k++) { const quando = t + h * 3600_000 + k * 1000; assert.equal(c2.permitido('3.3.3.3', quando), true); c2.registrar('3.3.3.3', quando); }
  assert.equal(c2.permitido('3.3.3.3', t + 5 * 3600_000), false);
  assert.equal(c2.permitido('3.3.3.3', t + 24 * 3600_000 + 5000), true, 'passado 1 dia, volta');
});

test('Cloudflare: faixas publicadas reconhecidas, IP de visitante não', () => {
  for (const ip of ['172.71.184.124', '172.69.151.198', '104.16.0.1', '2606:4700::1', '::ffff:172.71.1.2']) assert.equal(ehIpDaCloudflare(ip), true, ip);
  for (const ip of ['8.8.8.8', '10.0.0.7', '46.151.194.10', '2001:db8::1', '', 'texto']) assert.equal(ehIpDaCloudflare(ip), false, ip);
});

test('IP do cliente: CF-Connecting-IP só vale quando o salto confiável é da Cloudflare', () => {
  assert.equal(ipDoCliente('172.71.184.124', { 'cf-connecting-ip': '200.100.50.25' }), '200.100.50.25');
  assert.equal(ipDoCliente('172.71.184.124', { 'cf-connecting-ip': '2804:10:8036::1' }), '2804:10:8036::1');
  // acesso direto à Railway com o cabeçalho forjado: ignorado
  assert.equal(ipDoCliente('203.0.113.9', { 'cf-connecting-ip': '1.2.3.4' }), '203.0.113.9');
  // cabeçalho ausente, lixo, lista ou outro IP da Cloudflare: fica o IP resolvido
  assert.equal(ipDoCliente('172.71.184.124', {}), '172.71.184.124');
  assert.equal(ipDoCliente('172.71.184.124', { 'cf-connecting-ip': 'abc' }), '172.71.184.124');
  assert.equal(ipDoCliente('172.71.184.124', { 'cf-connecting-ip': '1.2.3.4, 5.6.7.8' }), '172.71.184.124');
  assert.equal(ipDoCliente('172.71.184.124', { 'cf-connecting-ip': '104.16.0.9' }), '172.71.184.124');
});

test('limite por IP conta o visitante, não o ponto de presença da Cloudflare', async () => {
  const app = Fastify();
  await app.register(rateLimit, { global: false, keyGenerator: (req) => ipDoCliente(req.ip, req.headers) });
  await app.register(formbody);
  app.post('/x', { config: { rateLimit: { max: 2, timeWindow: '1 minute' } } }, async () => ({ ok: true }));
  const enviar = (visitante: string) =>
    app.inject({ method: 'POST', url: '/x', remoteAddress: '172.71.184.124', headers: { 'cf-connecting-ip': visitante, 'content-type': 'application/x-www-form-urlencoded' }, payload: 'a=1' });
  assert.equal((await enviar('200.1.1.1')).statusCode, 200);
  assert.equal((await enviar('200.1.1.1')).statusCode, 200);
  assert.equal((await enviar('200.1.1.1')).statusCode, 429);
  // outra pessoa pelo MESMO ponto de presença da Cloudflare não é barrada
  assert.equal((await enviar('200.2.2.2')).statusCode, 200);
  await app.close();
});
