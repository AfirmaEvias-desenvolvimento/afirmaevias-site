// Login curto no painel do site (C23; o dono cobrou em 08/12/2026 que "só nome.sobrenome" não entrava). O painel tem login
// próprio: o campo era type="email" (o navegador barra o envio sem @) e a busca da conta era pelo texto exato.
import { test, vi, beforeEach } from 'vitest';
import assert from 'node:assert/strict';
import path from 'node:path';
import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import formbody from '@fastify/formbody';
import view from '@fastify/view';
import ejs from 'ejs';
process.env.DATABASE_URL ??= 'postgres://sem-uso:sem-uso@127.0.0.1:1/sem-uso'; // config.ts exige a variável; nada conecta

const chamadas = vi.hoisted(() => ({ autenticar: [] as string[], freio: [] as string[], falhas: [] as string[], limpas: [] as string[], auditoria: [] as unknown[], usuario: null as null | Record<string, any> }));
// O freio por conta fala com o banco (tentativas_login): aqui é substituído. A senha em si nunca é conferida no site: quem confere
// é o autenticador (sistema central de contas), injetado abaixo como falso.
vi.mock('./auth.js', () => ({
  COOKIE_SESSAO: '__Host-sae_site_sessao',
  autenticadorPadrao: () => { throw new Error('o teste injeta o autenticador'); },
  contaEstaFreada: async (email: string) => { chamadas.freio.push(email); return false; },
  limparTentativas: async (email: string) => { chamadas.limpas.push(email); },
  registrarTentativaFalha: async (email: string) => { chamadas.falhas.push(email); }
}));
vi.mock('./audit.js', () => ({ registrarAuditoria: async (o: unknown) => { chamadas.auditoria.push(o); } }));

const { emailDeLogin } = await import('./login-identificador.js');
const { rotasAdmin } = await import('./routes/admin.js');
const { config } = await import('./config.js');
const conteudo = await import('./content.js');
const { asset } = await import('./assets.js');

beforeEach(() => {
  chamadas.autenticar = []; chamadas.freio = []; chamadas.falhas = []; chamadas.limpas = []; chamadas.auditoria = []; chamadas.usuario = null;
});

async function app() {
  const a = Fastify();
  await a.register(cookie, { secret: 'segredo-de-teste-com-mais-de-32-caracteres' });
  await a.register(formbody);
  await a.register(view, {
    engine: { ejs },
    root: path.resolve(process.cwd(), 'src/views'),
    viewExt: 'ejs',
    defaultContext: { siteUrl: config.siteUrl, navegacao: conteudo.navegacao, empresa: conteudo.empresa, asset }
  });
  const autenticador = {
    entrar: async (_req: unknown, _reply: unknown, email: string) => {
      chamadas.autenticar.push(email);
      return chamadas.usuario ? { ok: true as const, usuario: chamadas.usuario } : { ok: false as const, motivo: 'negado' as const };
    },
    sessao: async () => null,
    usuario: async () => null,
    sair: async () => null,
    cookiePresente: () => false,
    limparCookies: () => {}
  };
  await a.register(rotasAdmin, { prefix: '/admin', autenticador: autenticador as any });
  return a;
}

test('emailDeLogin: parte local vira @afirmaevias.com.br; com @ vale como veio; inválido não ganha domínio', () => {
  assert.equal(emailDeLogin('gustavo.rocha'), 'gustavo.rocha@afirmaevias.com.br');
  assert.equal(emailDeLogin('  Gustavo.Rocha '), 'gustavo.rocha@afirmaevias.com.br');
  assert.equal(emailDeLogin('a_b+c-d'), 'a_b+c-d@afirmaevias.com.br');
  assert.equal(emailDeLogin('Gustavo.Rocha@AfirmaEvias.com.br'), 'gustavo.rocha@afirmaevias.com.br');
  assert.equal(emailDeLogin('alguem@gmail.com'), 'alguem@gmail.com');
  for (const ruim of ['', '   ', '.gustavo', 'gustavo.', 'gus..tavo', 'gustavo rocha', 'joão.silva', 'x'.repeat(65)]) {
    assert.ok(!emailDeLogin(ruim).endsWith('@afirmaevias.com.br'), `não completa: ${JSON.stringify(ruim)}`);
  }
});

test('tela de entrada do painel: campo de texto (sem type="email"), com os atributos do kit', async () => {
  const a = await app();
  try {
    const r = await a.inject({ method: 'GET', url: '/admin/login' });
    assert.equal(r.statusCode, 200);
    const campo = r.body.match(/<input[^>]*name="email"[^>]*>/)?.[0] ?? '';
    assert.match(campo, /type="text"/);
    assert.match(campo, /inputmode="email"/);
    assert.match(campo, /autocomplete="username"/);
    assert.match(campo, /autocapitalize="none"/);
    assert.doesNotMatch(r.body, /type="email"/);
  } finally {
    await a.close();
  }
});

test('POST /admin/login com "gustavo.rocha" confere a conta gustavo.rocha@afirmaevias.com.br e entra', async () => {
  const a = await app();
  try {
    chamadas.usuario = { id: 'u1', nome: 'Gustavo', email: 'gustavo.rocha@afirmaevias.com.br', papel: 'admin', ativo: true };
    const r = await a.inject({ method: 'POST', url: '/admin/login', headers: { 'content-type': 'application/x-www-form-urlencoded' }, payload: 'email=+Gustavo.Rocha+&senha=qualquer' });
    assert.equal(r.statusCode, 302);
    assert.equal(r.headers.location, '/admin');
    assert.deepEqual(chamadas.autenticar, ['gustavo.rocha@afirmaevias.com.br']);
    assert.deepEqual(chamadas.freio, ['gustavo.rocha@afirmaevias.com.br']);
    assert.deepEqual(chamadas.limpas, ['gustavo.rocha@afirmaevias.com.br']);
  } finally {
    await a.close();
  }
});

test('POST /admin/login curto com senha errada: mesma recusa, freio na conta completa e o texto digitado volta no campo', async () => {
  const a = await app();
  try {
    const r = await a.inject({ method: 'POST', url: '/admin/login', headers: { 'content-type': 'application/x-www-form-urlencoded' }, payload: 'email=gustavo.rocha&senha=errada' });
    assert.equal(r.statusCode, 401);
    assert.match(r.body, /E-mail ou senha não conferem\./);
    assert.match(r.body, /name="email"[^>]*value="gustavo\.rocha"/);
    assert.deepEqual(chamadas.falhas, ['gustavo.rocha@afirmaevias.com.br']);
    assert.deepEqual(chamadas.auditoria, [{ acao: 'login.falhou', detalhes: { email: 'gustavo.rocha@afirmaevias.com.br' }, ip: '127.0.0.1' }]);
  } finally {
    await a.close();
  }
});

test('POST /admin/login com e-mail completo de outro domínio continua como veio', async () => {
  const a = await app();
  try {
    await a.inject({ method: 'POST', url: '/admin/login', headers: { 'content-type': 'application/x-www-form-urlencoded' }, payload: 'email=Alguem%40Gmail.com&senha=x' });
    assert.deepEqual(chamadas.autenticar, ['alguem@gmail.com']);
  } finally {
    await a.close();
  }
});
