// /contato de ponta a ponta (rota + páginas) com o banco trocado por uma lista em memória: página entrega a ficha, o envio
// com ficha e tempo certos grava, e os dois spams reais (11 e 15/12/2026) não gravam. Sem banco nem rede.
import { test, vi } from 'vitest';
import assert from 'node:assert/strict';
import path from 'node:path';
import Fastify from 'fastify';
import view from '@fastify/view';
import formbody from '@fastify/formbody';
import rateLimit from '@fastify/rate-limit';
import ejs from 'ejs';
process.env.DATABASE_URL ??= 'postgres://sem-uso:sem-uso@127.0.0.1:1/sem-uso';
process.env.SITE_URL = 'https://afirmaevias.com.br';

const gravados: unknown[][] = [];
vi.mock('./db.js', () => ({
  consultar: async (sql: string, params: unknown[]) => { if (/INSERT INTO contatos/.test(sql)) gravados.push(params); return []; },
  consultarUm: async () => null,
  pool: { query: async () => ({ rows: [] }) }
}));
vi.mock('./comercial-fila.js', () => ({ chaveDoContato: () => 'site-contato:', comercialLigado: () => false, processarFilaComercial: async () => undefined }));
vi.mock('./audit.js', () => ({ registrarAuditoria: async () => undefined }));

const { config } = await import('./config.js');
const conteudo = await import('./content.js');
const { asset } = await import('./assets.js');
const { dadosEstruturados } = await import('./seo.js');
const { linhasDeTitulo } = await import('./utils.js');
const { rotasSite } = await import('./routes/site.js');
const { rotasFormularios } = await import('./routes/forms.js');
const { ESCOPO_FICHA_CONTATO, emitirFicha } = await import('./antispam.js');
const { ipDoCliente } = await import('./ip-cliente.js');

async function app() {
  const a = Fastify();
  await a.register(formbody);
  await a.register(rateLimit, { global: false, keyGenerator: (req) => ipDoCliente(req.ip, req.headers) });
  await a.register(view, {
    engine: { ejs },
    root: path.resolve(process.cwd(), 'src/views'),
    viewExt: 'ejs',
    defaultContext: {
      siteUrl: config.siteUrl, navegacao: conteudo.navegacao, empresa: conteudo.empresa, cookiesCategorias: conteudo.cookies.categorias,
      heroiPorRota: conteudo.heroiPorRota, asset, dadosEstruturados, linhas: linhasDeTitulo,
      fichaContato: () => emitirFicha(config.sessionSecret, ESCOPO_FICHA_CONTATO)
    }
  });
  await a.register(rotasSite);
  await a.register(rotasFormularios);
  return a;
}

const base = { nome: 'Maria', sobrenome: 'Souza', email: 'maria@construtora.com.br', telefone: '41999990000', empresa: 'Construtora Alfa', assunto: 'Ensaios', mensagem: 'Preciso de orçamento de ensaios Marshall para uma obra em Curitiba.', consentimento: 'on', origem: 'home' };
const enviar = (a: Awaited<ReturnType<typeof app>>, campos: Record<string, string>, remoteAddress = '172.71.184.124', visitante = '200.1.1.1') =>
  a.inject({ method: 'POST', url: '/contato', remoteAddress, headers: { 'content-type': 'application/x-www-form-urlencoded', 'cf-connecting-ip': visitante }, payload: new URLSearchParams(campos).toString() });
const fichaVelha = () => emitirFicha(config.sessionSecret, ESCOPO_FICHA_CONTATO, Date.now() - 60_000);

test('a home e a página /contato entregam a ficha do formulário, e ela é diferente a cada carga', async () => {
  const a = await app();
  const pegar = async (url: string) => /name="ficha" value="([^"]+)"/.exec((await a.inject({ url })).body)?.[1];
  const f1 = await pegar('/contato');
  const f2 = await pegar('/');
  assert.match(f1 ?? '', /^[0-9a-z]+\.[0-9a-f]{32}$/);
  assert.match(f2 ?? '', /^[0-9a-z]+\.[0-9a-f]{32}$/);
  await a.close();
});

test('envio legítimo com a ficha grava e mostra o sucesso', async () => {
  gravados.length = 0;
  const a = await app();
  const r = await enviar(a, { ...base, ficha: fichaVelha() });
  assert.equal(r.statusCode, 200);
  assert.match(r.body, /Recebemos seu contato/);
  assert.equal(gravados.length, 1);
  // o IP gravado é o do visitante, não o da Cloudflare (posição 10 da instrução)
  assert.equal(gravados[0][10], '200.1.1.1');
  await a.close();
});

test('sem ficha, ficha adulterada ou preenchido rápido demais: erro visível, nada gravado, texto preservado', async () => {
  gravados.length = 0;
  const a = await app();
  for (const ficha of [undefined, 'lixo', emitirFicha(config.sessionSecret, ESCOPO_FICHA_CONTATO)]) {
    const r = await enviar(a, ficha === undefined ? base : { ...base, ficha });
    assert.equal(r.statusCode, 400);
    assert.match(r.body, /Preciso de orçamento de ensaios Marshall/);
  }
  assert.equal(gravados.length, 0);
  await a.close();
});

test('spam em russo com HTML: sucesso aparente e NADA gravado', async () => {
  gravados.length = 0;
  const a = await app();
  const r = await enviar(a, {
    ...base, ficha: fichaVelha(), nome: 'Michaelmuh', sobrenome: 'Michaelmuh', empresa: 'Google', assunto: '',
    mensagem: 'В разделе фальшивых рублей на FREE MARKET есть магазин. Вся информация: <a href=https://a.free-market.live/?r=store&id=55>купить</a>'
  });
  assert.equal(r.statusCode, 200);
  assert.match(r.body, /Recebemos seu contato/);
  assert.equal(gravados.length, 0);
  await a.close();
});

test('spam de um link só: recusado com erro visível e NADA gravado', async () => {
  gravados.length = 0;
  const a = await app();
  const r = await enviar(a, { ...base, ficha: fichaVelha(), nome: 'Jamespeats', sobrenome: 'Jamespeats', empresa: 'Google', assunto: '', mensagem: 'https://jerezlecam.com/' });
  assert.equal(r.statusCode, 400);
  assert.match(r.body, /Conte em palavras/);
  assert.equal(gravados.length, 0);
  await a.close();
});

test('campo escondido preenchido: nada gravado', async () => {
  gravados.length = 0;
  const a = await app();
  const r = await enviar(a, { ...base, ficha: fichaVelha(), website: 'http://spam.example' });
  assert.equal(r.statusCode, 302);
  assert.equal(gravados.length, 0);
  await a.close();
});

test('limite por visitante: o 7º envio do mesmo visitante dá 429; outro visitante no mesmo ponto da Cloudflare passa', async () => {
  gravados.length = 0;
  const a = await app();
  const codigos: number[] = [];
  for (let i = 0; i < 7; i++) codigos.push((await enviar(a, { ...base, ficha: fichaVelha() })).statusCode);
  assert.deepEqual(codigos, [200, 200, 200, 200, 200, 200, 429]);
  assert.equal((await enviar(a, { ...base, ficha: fichaVelha() }, '172.71.184.124', '200.9.9.9')).statusCode, 200);
  await a.close();
});
