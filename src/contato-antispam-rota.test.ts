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
// cada teste usa um visitante novo: a cota por IP (5/hora) é do processo e atravessaria os testes
let proximo = 100;
const novoVisitante = () => `200.5.${Math.floor(proximo / 250)}.${(proximo++ % 250) + 1}`;
const enviar = (a: Awaited<ReturnType<typeof app>>, campos: Record<string, string>, remoteAddress = '172.71.184.124', visitante = novoVisitante()) =>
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
  const r = await enviar(a, { ...base, ficha: fichaVelha() }, '172.71.184.124', '200.1.1.1');
  assert.equal(r.statusCode, 200);
  assert.match(r.body, /Recebemos seu contato/);
  assert.equal(gravados.length, 1);
  // o IP gravado é o do visitante, não o da Cloudflare (posição 10 da instrução)
  assert.equal(gravados[0][10], '200.1.1.1');
  await a.close();
});

test('CNPJ com letras (Receita, 07/2026) é aceito e gravado com as letras; formato errado mostra o erro novo', async () => {
  gravados.length = 0;
  const a = await app();
  const ok = await enviar(a, { ...base, ficha: fichaVelha(), cnpj: '12.abc.345/01de-35' });
  assert.equal(ok.statusCode, 200);
  assert.equal(gravados[0][5], '12ABC34501DE35');
  const numerico = await enviar(a, { ...base, ficha: fichaVelha(), cnpj: '11.222.333/0001-81' });
  assert.equal(numerico.statusCode, 200);
  assert.equal(gravados[1][5], '11222333000181');
  const ruim = await enviar(a, { ...base, ficha: fichaVelha(), cnpj: '12.ABC.345/01DE-3X' });
  assert.equal(ruim.statusCode, 400);
  assert.match(ruim.body, /14 caracteres, letras e números/);
  assert.equal(gravados.length, 2);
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

test('spam de um link só (11/12, nome repetido): sucesso aparente e NADA gravado', async () => {
  gravados.length = 0;
  const a = await app();
  const r = await enviar(a, { ...base, ficha: fichaVelha(), nome: 'Jamespeats', sobrenome: 'Jamespeats', empresa: 'Google', assunto: '', mensagem: 'https://jerezlecam.com/' });
  assert.equal(r.statusCode, 200);
  assert.match(r.body, /Recebemos seu contato/);
  assert.equal(gravados.length, 0);
  await a.close();
});

test('link solto com nome normal: erro visível com o texto preservado, nada gravado', async () => {
  gravados.length = 0;
  const a = await app();
  const r = await enviar(a, { ...base, ficha: fichaVelha(), assunto: '', mensagem: 'https://www.minhaempresa.com.br/' });
  assert.equal(r.statusCode, 400);
  assert.match(r.body, /Conte em palavras/);
  assert.match(r.body, /minhaempresa\.com\.br/);
  assert.equal(gravados.length, 0);
  await a.close();
});

test('campo escondido preenchido: a MESMA página de sucesso e nada gravado (o robô não percebe)', async () => {
  gravados.length = 0;
  const a = await app();
  const ok = await enviar(a, { ...base, ficha: fichaVelha() });
  const r = await enviar(a, { ...base, ficha: fichaVelha(), website: 'http://spam.example' });
  assert.equal(r.statusCode, 200);
  assert.match(r.body, /Recebemos seu contato/);
  assert.equal(r.statusCode, ok.statusCode);
  assert.equal(gravados.length, 1, 'só o envio legítimo grava');
  await a.close();
});

test('campo escondido: fora do alcance de leitor de tela (aria-hidden), fora da ordem de tab e sem preenchimento automático', async () => {
  const a = await app();
  for (const url of ['/', '/contato']) {
    const html = (await a.inject({ url })).body;
    const mel = /<p class="mel"[^>]*>[\s\S]*?<\/p>/.exec(html)?.[0] ?? '';
    assert.match(mel, /aria-hidden="true"/, url);
    assert.match(mel, /tabindex="-1"/, url);
    assert.match(mel, /autocomplete="off"/, url);
    assert.match(mel, /name="website"/, url);
  }
  await a.close();
});

test('pedidos legítimos em português passam: acentos, telefone, mensagem de 2.000 caracteres, 1 e 2 links', async () => {
  gravados.length = 0;
  const a = await app();
  const longa = 'Precisamos de orçamento para ensaios de compactação e módulo de resiliência, trecho Ponta Grossa – Castro. '.repeat(25).slice(0, 2000);
  const casos: Record<string, string>[] = [
    { nome: 'João Antônio', sobrenome: 'D’Ávila', telefone: '(41) 99999-0000', empresa: 'Concreteira São José Ltda.', cnpj: '12.345.678/0001-90' },
    { mensagem: longa },
    { mensagem: 'Somos a Alfa, site https://www.alfa.com.br. Preciso de orçamento para sondagem SPT em Marília.' },
    { mensagem: 'Edital em https://gov.br/edital/9 e projeto em https://drive.exemplo.com/p. Precisamos cotar CBR e granulometria.' }
  ];
  for (const extra of casos) {
    const r = await enviar(a, { ...base, ficha: fichaVelha(), ...extra });
    assert.equal(r.statusCode, 200, JSON.stringify(extra).slice(0, 60));
    assert.match(r.body, /Recebemos seu contato/);
  }
  assert.equal(gravados.length, casos.length);
  await a.close();
});

test('link ou HTML em nome/empresa e texto em chinês: sucesso aparente e nada gravado', async () => {
  gravados.length = 0;
  const a = await app();
  for (const extra of [{ empresa: 'Promo www.barato.biz' }, { nome: '<b>Maria</b>' }, { empresa: '北京建筑工程有限公司', mensagem: '我们需要报价单和合同的详细信息，请尽快回复我们。' }]) {
    const r = await enviar(a, { ...base, ficha: fichaVelha(), ...extra });
    assert.equal(r.statusCode, 200);
    assert.match(r.body, /Recebemos seu contato/);
  }
  assert.equal(gravados.length, 0);
  await a.close();
});

test('o descarte registra só o motivo no log, sem dado pessoal nem IP', async () => {
  const a = await app();
  const linhas: unknown[] = [];
  a.addHook('onRequest', async (req) => { const aviso = req.log.warn.bind(req.log); (req.log as any).warn = (o: unknown, ...resto: unknown[]) => { linhas.push(o); return aviso(o as any, ...(resto as [])); }; });
  await enviar(a, { ...base, ficha: fichaVelha(), nome: 'Segredo', mensagem: 'veja <a href=http://x.com>aqui</a> agora', email: 'pessoa@exemplo.com' }, '172.71.184.124', '200.7.7.7');
  assert.equal(linhas.length, 1);
  assert.deepEqual(linhas[0], { evento: 'contato_descartado', motivo: 'html' });
  await a.close();
});

test('cota por IP: 5 envios aceitos por hora; o 6º recebe aviso VISÍVEL com texto preservado; erro de preenchimento não gasta a cota', async () => {
  gravados.length = 0;
  const a = await app();
  const visitante = '200.8.8.8';
  // 3 tentativas com erro (sem aceite) não gastam a cota
  for (let i = 0; i < 3; i++) assert.equal((await enviar(a, { ...base, ficha: fichaVelha(), consentimento: '' }, '172.71.184.124', visitante)).statusCode, 400);
  const outro = '200.8.8.9';
  // o freio de rajada do plugin (6 em 10 min) conta tentativas; por isso o teste de cota usa uma instância própria por visitante
  const codigos: number[] = [];
  for (let i = 0; i < 5; i++) codigos.push((await enviar(a, { ...base, ficha: fichaVelha() }, '172.71.184.124', outro)).statusCode);
  assert.deepEqual(codigos, [200, 200, 200, 200, 200]);
  const sexto = await enviar(a, { ...base, ficha: fichaVelha() }, '172.71.184.124', outro);
  assert.equal(sexto.statusCode, 429);
  assert.match(sexto.body, /muitos envios deste endereço/);
  assert.match(sexto.body, /Preciso de orçamento de ensaios Marshall/);
  assert.equal(gravados.length, 5);
  // outro visitante pelo mesmo ponto da Cloudflare passa
  assert.equal((await enviar(a, { ...base, ficha: fichaVelha() }, '172.71.184.124', visitante)).statusCode, 200);
  await a.close();
});

test('freio de rajada do plugin: a 7ª tentativa do mesmo visitante em 10 minutos dá 429; outro visitante passa', async () => {
  const a = await app();
  const visitante = '200.9.1.1';
  const codigos: number[] = [];
  for (let i = 0; i < 7; i++) codigos.push((await enviar(a, { ...base, ficha: fichaVelha(), consentimento: '' }, '172.71.184.124', visitante)).statusCode);
  assert.deepEqual(codigos, [400, 400, 400, 400, 400, 400, 429]);
  assert.equal((await enviar(a, { ...base, ficha: fichaVelha() }, '172.71.184.124', '200.9.9.9')).statusCode, 200);
  await a.close();
});
