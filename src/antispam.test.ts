// Antispam do /contato (src/antispam.ts) e IP atrás da Cloudflare (src/ip-cliente.ts). Os textos de spam são os dois que
// chegaram ao Comercial em 11 e 15/12/2026 (um em russo com HTML, outro só com um link).
import { test } from 'vitest';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import rateLimit from '@fastify/rate-limit';
import formbody from '@fastify/formbody';
import {
  ESCOPO_FICHA_CONTATO, ESPERA_MINIMA_S, VALIDADE_MAXIMA_S, avaliarContato, conferirFicha, emitirFicha, type CamposContato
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

test('mensagem que é só um link (11/12) é recusada com erro visível, não descartada', () => {
  const v = avaliarContato(campos({ nome: 'Jamespeats', sobrenome: 'Jamespeats', empresa: 'Google', assunto: '', mensagem: 'https://jerezlecam.com/' }));
  assert.equal(v.acao, 'recusar');
  assert.equal(v.acao === 'recusar' && v.motivo, 'so_link');
});

test('enxurrada de links e BBCode são descartados; nome repetido com link é recusado', () => {
  assert.deepEqual(avaliarContato(campos({ mensagem: 'veja http://a.com e http://b.com e http://c.com agora mesmo' })), { acao: 'descartar', motivo: 'muitos_links' });
  assert.equal(avaliarContato(campos({ mensagem: '[url=http://a.com]clique aqui para ver[/url]' })).acao, 'descartar');
  const v = avaliarContato(campos({ nome: 'Ana', sobrenome: 'ANA', mensagem: 'Preciso de orçamento, veja http://obra.com.br para detalhes da obra.' }));
  assert.equal(v.acao === 'recusar' && v.motivo, 'nome_repetido');
  // nome repetido sem link é só um nome esquisito: aceita
  assert.deepEqual(avaliarContato(campos({ nome: 'Ana', sobrenome: 'Ana' })), { acao: 'aceitar' });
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
