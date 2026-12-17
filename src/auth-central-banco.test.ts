// Login do painel /admin pelo sistema central de contas, ponta a ponta no servidor: rotas reais (rotasAdmin), cookie, sessão
// cifrada no Postgres e um sistema central FALSO no mesmo contrato (auth-falso-teste.ts; cada resposta passa pela validação de
// schema do cliente). Postgres de verdade (o embutido do repositório do Comercial HS, em pasta temporária e porta livre, que some
// ao fim), com o papel de runtime `site_app` (só DML), como na Railway. PULA se esse repositório não estiver ao lado (HS_DIR).
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createServer, type AddressInfo } from 'node:net';
import { pathToFileURL } from 'node:url';
import { randomUUID } from 'node:crypto';
import Fastify, { type FastifyInstance } from 'fastify';
import cookie from '@fastify/cookie';
import formbody from '@fastify/formbody';
import view from '@fastify/view';
import ejs from 'ejs';
import pg from 'pg';
import { aplicarRuntime, lerSql } from './migracao.js';
import { criarAuthFalso, type AuthFalso } from './auth-falso-teste.js';
import { criarServicosAuth, type ServicosAuth } from './auth-cliente.js';
import { ID_SESSAO, cifrar, decifrar, sha256, subchaveSessao } from './auth-sessao.js';
import { valido } from './integracao-contrato.js';

const hs = path.resolve(process.env.HS_DIR ?? path.join(process.cwd(), '..', '..', 'aevias_comercial_HS'));
const script = path.join(hs, 'scripts', 'pg-embutido.mjs');
const temPg = fs.existsSync(script) && fs.existsSync(path.join(hs, 'node_modules', 'embedded-postgres'));
const portaLivre = () =>
  new Promise<number>((resolver) => {
    const s = createServer();
    s.listen(0, '127.0.0.1', () => {
      const p = (s.address() as AddressInfo).port;
      s.close(() => resolver(p));
    });
  });

const SENHA = 'Senha-Ficticia-Que-Nao-Pode-Vazar-4417';
const SENHA_NOVA = 'Outra-Senha-Ficticia-Nova-9931';
const ADMIN = 'gustavo.rocha@afirmaevias.com.br';
const EDITOR = 'editor@afirmaevias.com.br';
const INATIVO = 'inativo@afirmaevias.com.br';
const SEM_ACESSO = 'semacesso@afirmaevias.com.br';
const SEM_PERFIL = 'semperfil@afirmaevias.com.br';
const GENERICA = 'E-mail ou senha não conferem.';
const CHAVE = subchaveSessao('segredo-de-teste-do-painel-0123456789abcdef0123456789');
const NOME_COOKIE = '__Host-sae_site_sessao';

let dir = '';
let servidor: { stop: () => Promise<void>; urls: { migracao: string } };
let dono: pg.Client;
let pool: pg.Pool;
let falso: AuthFalso;
let logs: string[] = [];
let posMigracao: { hash: string | null; sessaoAntiga: number } = { hash: null, sessaoAntiga: 0 };
let ctx: { COOKIE_SESSAO: string; criarAutenticador: any; rotasAdmin: any; limparSessoesExpiradas: () => Promise<void>; config: any; conteudo: any; asset: any; formatarData: any };

const consulta = async (sql: string, p: unknown[] = []) => (await dono.query(sql, p as any[])).rows;
const ID_A = randomUUID();

beforeAll(async () => {
  if (!temPg) return;
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'site-auth-central-'));
  const { iniciarPg } = await import(pathToFileURL(script).href);
  servidor = await iniciarPg({ dir, porta: await portaLivre(), banco: 'site_auth_central' });
  dono = new pg.Client({ connectionString: servidor.urls.migracao });
  await dono.connect();
  const senhaApp = 'senha-de-teste-' + Math.random().toString(36).slice(2);
  const urlApp = new URL(servidor.urls.migracao);
  urlApp.username = 'site_app';
  urlApp.password = senhaApp;
  await dono.query('DROP ROLE IF EXISTS site_app');
  await dono.query(`CREATE ROLE site_app LOGIN PASSWORD '${senhaApp}'`);
  // banco "de antes" do login central: as duas tabelas como eram (senha_hash obrigatório, sessão com token em claro) e dados reais
  await dono.query(`
    CREATE TABLE admin_usuarios (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(), nome TEXT NOT NULL, email TEXT NOT NULL UNIQUE, senha_hash TEXT NOT NULL,
      papel TEXT NOT NULL DEFAULT 'editor', ativo BOOLEAN NOT NULL DEFAULT TRUE, ultimo_acesso TIMESTAMPTZ, criado_em TIMESTAMPTZ NOT NULL DEFAULT now());
    CREATE TABLE admin_sessoes (
      token TEXT PRIMARY KEY, usuario_id UUID NOT NULL REFERENCES admin_usuarios(id) ON DELETE CASCADE, ip TEXT, user_agent TEXT,
      expira_em TIMESTAMPTZ NOT NULL, criado_em TIMESTAMPTZ NOT NULL DEFAULT now());
    INSERT INTO admin_usuarios (nome, email, senha_hash, papel) VALUES ('Antigo', 'antigo@exemplo.test', '$2a$12$hash-legado-que-a-migracao-nao-pode-tocar', 'admin');
    INSERT INTO admin_sessoes (token, usuario_id, expira_em) SELECT 'token-em-claro-de-antes', id, now() + interval '1 hour' FROM admin_usuarios;
  `);
  // o que o site-migrate faz, duas vezes (roda a cada deploy)
  for (let i = 0; i < 2; i++) {
    await dono.query(lerSql('schema.sql'));
    await aplicarRuntime(dono);
  }
  posMigracao = {
    hash: (await dono.query(`SELECT senha_hash FROM admin_usuarios WHERE email = 'antigo@exemplo.test'`)).rows[0]?.senha_hash ?? null,
    sessaoAntiga: (await dono.query(`SELECT count(*)::int AS n FROM admin_sessoes WHERE token = 'token-em-claro-de-antes'`)).rows[0].n
  };
  process.env.DATABASE_URL = urlApp.toString();
  process.env.NODE_ENV = 'development';
  process.env.SESSION_SECRET = 'segredo-de-teste-do-painel-0123456789abcdef0123456789';
  const { pool: poolApp } = await import('./db.js');
  pool = poolApp as unknown as pg.Pool;
  const auth = await import('./auth.js');
  const admin = await import('./routes/admin.js');
  const { config } = await import('./config.js');
  const utils = await import('./utils.js');
  ctx = {
    COOKIE_SESSAO: auth.COOKIE_SESSAO,
    criarAutenticador: auth.criarAutenticador,
    rotasAdmin: admin.rotasAdmin,
    limparSessoesExpiradas: auth.limparSessoesExpiradas,
    config,
    conteudo: await import('./content.js'),
    asset: (await import('./assets.js')).asset,
    formatarData: utils.formatarData
  };
}, 180_000);

afterAll(async () => {
  if (!temPg) return;
  await pool?.end().catch(() => {});
  await dono?.query('DROP OWNED BY site_app').catch(() => {});
  await dono?.end().catch(() => {});
  await servidor?.stop();
  fs.rmSync(dir, { recursive: true, force: true });
});

beforeEach(async () => {
  if (!temPg) return;
  await dono.query('TRUNCATE admin_sessoes, tentativas_login, auditoria');
  await dono.query('DELETE FROM admin_usuarios');
  const perfil = (nome: string, email: string, papel: string, ativo = true) =>
    dono.query(`INSERT INTO admin_usuarios (nome, email, papel, ativo, senha_hash) VALUES ($1,$2,$3,$4,'legado-nao-usar')`, [nome, email, papel, ativo]);
  await perfil('Gustavo', ADMIN, 'admin');
  await perfil('Editora', EDITOR, 'editor');
  await perfil('Inativo', INATIVO, 'editor', false);
  await perfil('Sem Acesso', SEM_ACESSO, 'editor');
  falso = criarAuthFalso();
  for (const email of [ADMIN, EDITOR, INATIVO, SEM_PERFIL]) falso.conta(email, { senha: SENHA, acesso: true });
  falso.conta(SEM_ACESSO, { senha: SENHA, acesso: false });
  logs = [];
});

async function montar(servicos: ServicosAuth | null = criarServicosAuth(falso.chamar), extra: { agora?: () => number } = {}): Promise<FastifyInstance> {
  const autenticador = ctx.criarAutenticador({ servicos, banco: pool, chave: CHAVE, ...extra });
  const a = Fastify({ logger: { level: 'trace', stream: { write: (l: string) => void logs.push(l) } }, trustProxy: true });
  await a.register(cookie, { secret: 'segredo-de-teste-com-mais-de-32-caracteres' });
  await a.register(formbody);
  await a.register(view, {
    engine: { ejs },
    root: path.resolve(process.cwd(), 'src/views'),
    viewExt: 'ejs',
    defaultContext: { siteUrl: ctx.config.siteUrl, navegacao: ctx.conteudo.navegacao, empresa: ctx.conteudo.empresa, asset: ctx.asset, formatarData: ctx.formatarData }
  });
  await a.register(ctx.rotasAdmin, { prefix: '/admin', autenticador });
  return a;
}

const FORM = { 'content-type': 'application/x-www-form-urlencoded' };
const post = (a: FastifyInstance, url: string, campos: Record<string, string>, cookieHeader = '', headers: Record<string, string> = {}) =>
  a.inject({ method: 'POST', url, headers: { ...FORM, ...(cookieHeader ? { cookie: cookieHeader } : {}), ...headers }, payload: new URLSearchParams(campos).toString() });
const get = (a: FastifyInstance, url: string, cookieHeader = '') => a.inject({ method: 'GET', url, headers: cookieHeader ? { cookie: cookieHeader } : {} });

const setCookies = (r: { headers: Record<string, any> }): string[] => [r.headers['set-cookie'] ?? []].flat() as string[];
const cookieDaSessao = (r: { headers: Record<string, any> }) => setCookies(r).find((c) => c.startsWith(`${NOME_COOKIE}=`));
const valorDoCookie = (c: string) => c.split(';')[0].slice(NOME_COOKIE.length + 1);

/** Entra pela rota real e devolve o cabeçalho Cookie pronto para as próximas requisições. */
async function entrar(a: FastifyInstance, email = ADMIN, senha = SENHA) {
  const r = await post(a, '/admin/login', { email, senha });
  expect(r.statusCode).toBe(302);
  const c = cookieDaSessao(r)!;
  expect(c).toBeTruthy();
  return { cabecalho: `${NOME_COOKIE}=${valorDoCookie(c)}`, id: valorDoCookie(c), resposta: r };
}

const semEco = (html: string) => html.replace(/value="[^"]*"/g, 'value=""');
const acoes = async () => (await consulta('SELECT acao FROM auditoria ORDER BY id')).map((l: any) => l.acao);
const caminhos = () => falso.f.chamadas.map((c) => c.caminho);

describe.skipIf(!temPg)('login do painel pelo sistema central (Postgres embutido, papel site_app)', () => {
  test('migração aditiva: colunas novas, senha_hash opcional e nenhum hash antigo tocado; rodar de novo não muda nada', async () => {
    const colunas = await consulta(
      `SELECT table_name, column_name, is_nullable, data_type FROM information_schema.columns
        WHERE (table_name = 'admin_usuarios' AND column_name IN ('senha_hash','auth_user_id'))
           OR (table_name = 'admin_sessoes' AND column_name IN ('tokens_enc','auth_user_id','auth_expira_em')) ORDER BY 1, 2`
    );
    expect(colunas.map((c: any) => `${c.table_name}.${c.column_name}:${c.data_type}:${c.is_nullable}`)).toEqual([
      'admin_sessoes.auth_expira_em:timestamp with time zone:YES',
      'admin_sessoes.auth_user_id:uuid:YES',
      'admin_sessoes.tokens_enc:text:YES',
      'admin_usuarios.auth_user_id:uuid:YES',
      'admin_usuarios.senha_hash:text:YES'
    ]);
    // nenhum dado antigo foi tocado: o hash de antes segue lá, e a sessão antiga (token em claro) também, só que inválida
    expect(posMigracao).toEqual({ hash: '$2a$12$hash-legado-que-a-migracao-nao-pode-tocar', sessaoAntiga: 1 });
    const indice = await consulta(`SELECT indexdef FROM pg_indexes WHERE indexname = 'admin_usuarios_auth_user_id_uq'`);
    expect(indice[0].indexdef).toMatch(/UNIQUE.*auth_user_id/);
    // o vínculo é único: duas contas de painel nunca ficam com a mesma conta central
    await dono.query(`UPDATE admin_usuarios SET auth_user_id = $1 WHERE email = $2`, [ID_A, ADMIN]);
    await expect(dono.query(`UPDATE admin_usuarios SET auth_user_id = $1 WHERE email = $2`, [ID_A, EDITOR])).rejects.toThrow(/duplicate|duplicad/);
  });

  test('login: C23 completa o e-mail, entra, cookie __Host- de 256 bits, só o SHA-256 no banco e as chaves cifradas', async () => {
    const a = await montar();
    const r = await post(a, '/admin/login', { email: ' Gustavo.Rocha ', senha: SENHA });
    expect(r.statusCode).toBe(302);
    expect(r.headers.location).toBe('/admin');
    const c = cookieDaSessao(r)!;
    expect(c).toMatch(/; Path=\/(;|$)/);
    expect(c).toMatch(/; HttpOnly/i);
    expect(c).toMatch(/; Secure/i);
    expect(c).toMatch(/; SameSite=Lax/i);
    expect(c).not.toMatch(/Domain=/i);
    const maxAge = Number(c.match(/Max-Age=(\d+)/)![1]);
    expect(maxAge).toBeGreaterThan(0);
    expect(maxAge).toBeLessThanOrEqual(86400);
    const id = valorDoCookie(c);
    expect(id).toMatch(ID_SESSAO);
    expect(Buffer.from(id, 'base64url')).toHaveLength(32);
    expect(c).not.toContain('.'); // sem assinatura: o identificador é aleatório, não um token com estrutura

    // o sistema central viu o pedido do contrato, com o e-mail completo e o IP do cliente; depois confirmou a sessão
    expect(caminhos()).toEqual(['/v1/login/password', '/v1/authorize']);
    const pedido = falso.f.chamadas[0].corpo;
    expect(valido('LoginPasswordRequest', pedido)).toBe(true);
    expect(pedido).toMatchObject({ app_code: 'institucional', email: ADMIN, password: SENHA, client_ip: '127.0.0.1' });

    const linhas = await consulta('SELECT * FROM admin_sessoes');
    expect(linhas).toHaveLength(1);
    expect(linhas[0].token).toBe(sha256(id));
    expect(linhas[0].token).not.toBe(id);
    expect(linhas[0].tokens_enc).not.toContain(falso.f.ultimoLogin!.access_key);
    expect(linhas[0].tokens_enc).not.toContain(falso.f.ultimoLogin!.refresh_key);
    const estado = decifrar(CHAVE, linhas[0].tokens_enc)!;
    expect(estado.access_key).toBe(falso.f.ultimoLogin!.access_key);
    expect(estado.refresh_key).toBe(falso.f.ultimoLogin!.refresh_key);
    const [perfil] = await consulta('SELECT auth_user_id, ultimo_acesso FROM admin_usuarios WHERE email = $1', [ADMIN]);
    expect(perfil.auth_user_id).toBe(falso.f.contas.get(ADMIN)!.id);
    expect(perfil.ultimo_acesso).not.toBeNull();
    expect(linhas[0].auth_user_id).toBe(perfil.auth_user_id);
    expect(await acoes()).toEqual(['usuario.vinculado', 'login.ok']);
    await a.close();
  });

  test('a cada requisição o /v1/authorize é chamado (sem cache positivo) e só então o perfil local vale', async () => {
    const a = await montar();
    const { cabecalho } = await entrar(a);
    falso.limpar();
    for (let i = 1; i <= 3; i++) {
      const r = await get(a, '/admin/usuarios', cabecalho);
      expect(r.statusCode).toBe(200);
      expect(r.body).toContain('Usuários do painel');
      expect(falso.contagem('/v1/authorize')).toBe(i);
    }
    expect(caminhos().every((c) => c === '/v1/authorize')).toBe(true);
    const corpo = falso.f.chamadas[0].corpo;
    expect(valido('AuthorizeRequest', corpo)).toBe(true);
    expect(corpo.app_code).toBe('institucional');
    // perfil desativado no painel: o sistema central continua dizendo sim, mas a sessão cai na próxima requisição
    await dono.query('UPDATE admin_usuarios SET ativo = FALSE WHERE email = $1', [ADMIN]);
    const r = await get(a, '/admin/usuarios', cabecalho);
    expect(r.statusCode).toBe(302);
    expect(r.headers.location).toMatch(/^\/admin\/login/);
    expect(await consulta('SELECT 1 FROM admin_sessoes')).toHaveLength(0);
    await a.close();
  });

  test('mesma resposta genérica para senha errada, e-mail inexistente, conta sem acesso, perfil inativo e conta sem perfil', async () => {
    await dono.query(`INSERT INTO admin_usuarios (nome, email, papel, auth_user_id) VALUES ('Trocado', 'trocado@afirmaevias.com.br', 'editor', $1)`, [randomUUID()]);
    falso.conta('trocado@afirmaevias.com.br', { senha: SENHA, acesso: true }); // mesmo e-mail do perfil, mas OUTRA conta central
    const a = await montar();
    const casos: [string, string][] = [
      [ADMIN, SENHA + 'x'],
      ['ninguem@afirmaevias.com.br', SENHA],
      [SEM_ACESSO, SENHA],
      [INATIVO, SENHA],
      [SEM_PERFIL, SENHA],
      ['trocado@afirmaevias.com.br', SENHA],
      [ADMIN, '']
    ];
    const corpos = new Set<string>();
    for (const [email, senha] of casos) {
      const antes = falso.f.chamadas.length;
      const r = await post(a, '/admin/login', { email, senha });
      expect(r.statusCode, email).toBe(401);
      expect(r.body).toContain(GENERICA);
      expect(cookieDaSessao(r)).toBeUndefined();
      corpos.add(semEco(r.body));
      // quando o sistema central abriu uma sessão que o painel não aceitou, ela é encerrada na hora
      const novas = falso.f.chamadas.slice(antes).map((c) => c.caminho);
      if (novas.includes('/v1/authorize')) {
        expect(novas, email).toContain('/v1/login/logout');
        const k = falso.f.ultimoLogin!;
        expect(falso.f.acessos.has(k.access_key), email).toBe(false);
        expect(falso.f.renovacoes.has(k.refresh_key), email).toBe(false);
      }
    }
    expect(corpos.size).toBe(1); // nenhuma diferença visível entre os casos
    expect(await consulta('SELECT 1 FROM admin_sessoes')).toHaveLength(0);
    // nada de vínculo indevido: perfil inativo e perfil já ligado a outra conta seguem como estavam
    const [inativo] = await consulta('SELECT auth_user_id FROM admin_usuarios WHERE email = $1', [INATIVO]);
    expect(inativo.auth_user_id).toBeNull();
    const [trocado] = await consulta(`SELECT auth_user_id FROM admin_usuarios WHERE email = 'trocado@afirmaevias.com.br'`);
    expect(trocado.auth_user_id).not.toBe(falso.f.contas.get('trocado@afirmaevias.com.br')!.id);
    expect(await acoes()).not.toContain('usuario.vinculado');
    expect((await acoes()).filter((x) => x === 'login.falhou')).toHaveLength(casos.length);
    await a.close();
  });

  test('freio por conta continua: com a conta freada o sistema central nem é consultado e a resposta é a mesma', async () => {
    const a = await montar();
    for (let i = 0; i < 8; i++) expect((await post(a, '/admin/login', { email: ADMIN, senha: 'errada-' + i })).statusCode).toBe(401);
    falso.limpar();
    const r = await post(a, '/admin/login', { email: ADMIN, senha: SENHA }); // senha CERTA, mas a conta está freada
    expect(r.statusCode).toBe(401);
    expect(r.body).toContain(GENERICA);
    expect(caminhos()).toEqual([]);
    expect(await acoes()).toContain('login.freado');
    expect(await consulta('SELECT 1 FROM tentativas_login')).toHaveLength(8); // freada não registra nova tentativa
    await a.close();
  });

  test('sistema central fora do ar, 5xx, dois fatores ou sem configuração: 503, sem cookie e sem login alternativo', async () => {
    const variantes: [string, () => Promise<FastifyInstance>][] = [
      ['fora do ar', async () => ((falso.f.fora = true), montar())],
      ['5xx', async () => ((falso.f.erro5xx = true), montar())],
      ['pede dois fatores', async () => ((falso.f.mfa = true), montar())],
      ['sem configuração', () => montar(null)]
    ];
    for (const [rotulo, criar] of variantes) {
      beforeEachFalso();
      const a = await criar();
      const r = await post(a, '/admin/login', { email: ADMIN, senha: SENHA });
      expect(r.statusCode, rotulo).toBe(503);
      expect(r.headers['retry-after'], rotulo).toBe('30');
      expect(r.body, rotulo).toContain('Não foi possível entrar agora');
      expect(r.body, rotulo).not.toContain(GENERICA);
      expect(cookieDaSessao(r), rotulo).toBeUndefined();
      expect(await consulta('SELECT 1 FROM admin_sessoes'), rotulo).toHaveLength(0);
      expect(await consulta('SELECT 1 FROM tentativas_login'), rotulo).toHaveLength(0); // indisponibilidade não gasta o freio de ninguém
      await a.close();
    }
  });

  test('sistema central fora do ar com sessão aberta: 503 e acesso negado, mas a sessão local fica e volta quando ele volta', async () => {
    const a = await montar();
    const { cabecalho } = await entrar(a);
    falso.f.fora = true;
    const r = await get(a, '/admin/usuarios', cabecalho);
    expect(r.statusCode).toBe(503);
    expect(r.body).not.toContain('Usuários do painel');
    expect(r.headers.location).toBeUndefined();
    expect(await consulta('SELECT 1 FROM admin_sessoes')).toHaveLength(1);
    const post503 = await post(a, '/admin/usuarios/' + randomUUID() + '/alternar', {}, cabecalho);
    expect(post503.statusCode).toBe(503);
    falso.f.fora = false;
    expect((await get(a, '/admin/usuarios', cabecalho)).statusCode).toBe(200);
    // e a tela de entrada abre mesmo com ele fora do ar
    falso.f.fora = true;
    expect((await get(a, '/admin/login', cabecalho)).statusCode).toBe(200);
    await a.close();
  });

  test('401/403 do sistema central apagam a sessão local, limpam o cookie e mandam ao login', async () => {
    const a = await montar();
    const retirar: [string, () => void][] = [
      ['sessão revogada', () => falso.f.acessos.clear()],
      ['acesso ao app retirado', () => (falso.f.contas.get(ADMIN)!.acesso = false)],
      ['conta bloqueada', () => (falso.f.contas.get(ADMIN)!.bloqueada = true)]
    ];
    for (const [rotulo, quebrar] of retirar) {
      falso.f.contas.get(ADMIN)!.acesso = true;
      falso.f.contas.get(ADMIN)!.bloqueada = false;
      const { cabecalho } = await entrar(a);
      quebrar();
      const r = await get(a, '/admin/usuarios', cabecalho);
      expect(r.statusCode, rotulo).toBe(302);
      expect(r.headers.location, rotulo).toBe('/admin/login?destino=%2Fadmin%2Fusuarios');
      expect(setCookies(r).some((c) => c.startsWith(`${NOME_COOKIE}=;`) && /Max-Age=0/i.test(c)), rotulo).toBe(true);
      expect(await consulta('SELECT 1 FROM admin_sessoes'), rotulo).toHaveLength(0);
      // a pessoa continua sem sessão: o mesmo cookie não abre mais nada
      expect((await get(a, '/admin/usuarios', cabecalho)).statusCode, rotulo).toBe(302);
    }
    await a.close();
  });

  test('senha trocada em outro sistema derruba a sessão do painel na próxima requisição; a senha nova entra e a antiga não', async () => {
    const a = await montar();
    const { cabecalho } = await entrar(a);
    expect((await get(a, '/admin/usuarios', cabecalho)).statusCode).toBe(200);
    falso.trocarSenhaFora(ADMIN, SENHA_NOVA); // em outro sistema; o sistema central revoga todas as sessões da pessoa
    const r = await get(a, '/admin/usuarios', cabecalho);
    expect(r.statusCode).toBe(302);
    expect(r.headers.location).toMatch(/^\/admin\/login/);
    expect(await consulta('SELECT 1 FROM admin_sessoes')).toHaveLength(0);
    expect((await post(a, '/admin/login', { email: ADMIN, senha: SENHA })).statusCode).toBe(401);
    await entrar(a, ADMIN, SENHA_NOVA);
    await a.close();
  });

  test('renovação: chave perto de vencer é renovada (rotativa, uma vez por vez) antes do authorize; renovação recusada derruba a sessão', async () => {
    falso.f.duracaoAcesso = 10_000; // menos que os 30 s de folga: toda requisição renova
    const a = await montar();
    const { cabecalho } = await entrar(a);
    const [antes] = await consulta('SELECT tokens_enc FROM admin_sessoes');
    falso.limpar();
    // duas requisições juntas: a linha é travada, então cada uma renova com a chave que a anterior deixou (nada de reuso)
    const rs = await Promise.all([get(a, '/admin/usuarios', cabecalho), get(a, '/admin/usuarios', cabecalho)]);
    expect(rs.map((r) => r.statusCode)).toEqual([200, 200]);
    expect(falso.contagem('/v1/login/refresh')).toBe(2);
    expect(falso.contagem('/v1/authorize')).toBe(2);
    const ordem = caminhos();
    expect(ordem.indexOf('/v1/login/refresh')).toBeLessThan(ordem.indexOf('/v1/authorize'));
    const [depois] = await consulta('SELECT tokens_enc FROM admin_sessoes');
    expect(depois.tokens_enc).not.toBe(antes.tokens_enc);
    expect(valido('LoginRefreshRequest', falso.f.chamadas.find((c) => c.caminho === '/v1/login/refresh')!.corpo)).toBe(true);

    falso.f.renovacoes.clear(); // o sistema central não reconhece mais a chave de renovação
    const r = await get(a, '/admin/usuarios', cabecalho);
    expect(r.statusCode).toBe(302);
    expect(await consulta('SELECT 1 FROM admin_sessoes')).toHaveLength(0);
    await a.close();
  });

  test('sessão de 24 h no máximo e nunca além do fim da sessão do sistema central; cookie com a mesma duração', async () => {
    const a = await montar();
    falso.f.duracaoSessao = 48 * 3600_000; // o sistema central deixaria 48 h
    const longa = await entrar(a);
    const [l1] = await consulta(`SELECT extract(epoch FROM expira_em - now()) AS s, auth_expira_em FROM admin_sessoes`);
    expect(Number(l1.s)).toBeLessThanOrEqual(86400);
    expect(Number(l1.s)).toBeGreaterThan(86400 - 60);
    expect(Number(cookieDaSessao(longa.resposta)!.match(/Max-Age=(\d+)/)![1])).toBeLessThanOrEqual(86400);
    expect(Date.parse(l1.auth_expira_em) - Date.now()).toBeGreaterThan(47 * 3600_000); // o fim central fica registrado

    await dono.query('TRUNCATE admin_sessoes');
    falso.f.duracaoSessao = 600_000; // 10 minutos
    const curta = await entrar(a);
    const [l2] = await consulta(`SELECT extract(epoch FROM expira_em - now()) AS s FROM admin_sessoes`);
    expect(Number(l2.s)).toBeLessThanOrEqual(600);
    expect(Number(l2.s)).toBeGreaterThan(540);
    expect(Number(cookieDaSessao(curta.resposta)!.match(/Max-Age=(\d+)/)![1])).toBeLessThanOrEqual(600);
    // sessão vencida no banco não vale, mesmo com o sistema central dizendo sim
    await dono.query(`UPDATE admin_sessoes SET expira_em = now() - interval '1 second'`);
    expect((await get(a, '/admin/usuarios', curta.cabecalho)).statusCode).toBe(302);
    expect(falso.contagem('/v1/authorize')).toBe(2); // só o do login: a vencida nem chegou a perguntar
    await a.close();
  });

  test('Minha senha: manda a chave da sessão e a senha atual ao sistema central, apaga as sessões da pessoa e leva ao login', async () => {
    const a = await montar();
    const { cabecalho } = await entrar(a);
    const chaveDaSessao = falso.f.ultimoLogin!.access_key;
    const outra = await entrar(a); // segunda sessão da mesma pessoa
    falso.limpar();

    // validações locais: nem chamam o sistema central
    for (const [campos, msg] of [
      [{ senhaAtual: SENHA, senhaNova: 'curta', senhaRepetida: 'curta' }, 'pelo menos 8 caracteres'],
      [{ senhaAtual: SENHA, senhaNova: SENHA_NOVA, senhaRepetida: SENHA_NOVA + 'x' }, 'confirmação não bate'],
      [{ senhaAtual: SENHA, senhaNova: SENHA, senhaRepetida: SENHA }, 'precisa ser diferente']
    ] as const) {
      const r = await post(a, '/admin/minha-senha', campos, outra.cabecalho);
      expect(r.statusCode).toBe(400);
      expect(r.body).toContain(msg);
    }
    expect(caminhos().filter((c) => c === '/v1/account/password')).toEqual([]);

    // senha atual errada: o sistema central recusa e a sessão continua
    const errada = await post(a, '/admin/minha-senha', { senhaAtual: 'errada', senhaNova: SENHA_NOVA, senhaRepetida: SENHA_NOVA }, outra.cabecalho);
    expect(errada.statusCode).toBe(400);
    expect(errada.body).toContain('A senha atual não confere.');
    expect((await get(a, '/admin/usuarios', outra.cabecalho)).statusCode).toBe(200);

    // senha nova que o sistema central não aceita
    const fraca = await post(a, '/admin/minha-senha', { senhaAtual: SENHA, senhaNova: 'fraca-demais', senhaRepetida: 'fraca-demais' }, outra.cabecalho);
    expect(fraca.statusCode).toBe(400);
    expect(fraca.body).toContain('não foi aceita');

    falso.limpar();
    const ok = await post(a, '/admin/minha-senha', { senhaAtual: SENHA, senhaNova: SENHA_NOVA, senhaRepetida: SENHA_NOVA }, outra.cabecalho);
    expect(ok.statusCode).toBe(302);
    expect(ok.headers.location).toBe('/admin/login?aviso=Senha+alterada.+Entre+de+novo.');
    expect(setCookies(ok).some((c) => c.startsWith(`${NOME_COOKIE}=;`) && /Max-Age=0/i.test(c))).toBe(true);
    const troca = falso.f.chamadas.find((c) => c.caminho === '/v1/account/password')!;
    expect(valido('AccountPasswordRequest', troca.corpo)).toBe(true);
    expect(troca.corpo).toMatchObject({ app_code: 'institucional', access_key: falso.f.chamadas.find((c) => c.caminho === '/v1/authorize')!.corpo.subject_token, current_password: SENHA, new_password: SENHA_NOVA });
    expect(troca.corpo.access_key).not.toBe(chaveDaSessao); // é a da sessão que fez o pedido (a segunda), nunca algo vindo do navegador
    expect(troca.corpo.password_ticket).toBeUndefined();
    // todas as sessões locais da pessoa saíram, e o sistema central também as revogou
    expect(await consulta('SELECT 1 FROM admin_sessoes')).toHaveLength(0);
    expect(falso.f.acessos.size).toBe(0);
    expect((await get(a, '/admin/usuarios', cabecalho)).statusCode).toBe(302);
    expect(await acoes()).toContain('senha.alterada');
    await entrar(a, ADMIN, SENHA_NOVA);
    await a.close();
  });

  test('Minha senha com o sistema central fora do ar ou no limite: a senha não muda e a sessão fica', async () => {
    const a = await montar();
    const { cabecalho } = await entrar(a);
    falso.f.limite = true;
    const limite = await post(a, '/admin/minha-senha', { senhaAtual: SENHA, senhaNova: SENHA_NOVA, senhaRepetida: SENHA_NOVA }, cabecalho);
    expect(limite.statusCode).toBe(429);
    falso.f.limite = false;
    falso.f.foraEm.add('/v1/account/password'); // o resto responde: é a própria troca que não completa
    const fora = await post(a, '/admin/minha-senha', { senhaAtual: SENHA, senhaNova: SENHA_NOVA, senhaRepetida: SENHA_NOVA }, cabecalho);
    expect(fora.statusCode).toBe(503);
    expect(fora.body).toContain('Não foi possível alterar a senha agora');
    expect(await consulta('SELECT 1 FROM admin_sessoes')).toHaveLength(1);
    expect(falso.f.contas.get(ADMIN)!.senha).toBe(SENHA);
    await a.close();
  });

  test('sair: o lado local primeiro (funciona com o sistema central fora do ar) e depois /v1/login/logout', async () => {
    const a = await montar();
    const { cabecalho } = await entrar(a);
    const chaves = { ...falso.f.ultimoLogin! };
    falso.limpar();
    const r = await post(a, '/admin/sair', {}, cabecalho);
    expect(r.statusCode).toBe(302);
    expect(r.headers.location).toBe('/admin/login');
    expect(setCookies(r).some((c) => c.startsWith(`${NOME_COOKIE}=;`) && /Max-Age=0/i.test(c))).toBe(true);
    expect(caminhos()).toEqual(['/v1/login/logout']); // sem authorize no meio: sair não depende de ele responder
    expect(falso.f.chamadas[0].corpo).toMatchObject({ app_code: 'institucional', scope: 'app', access_key: chaves.access_key, refresh_key: chaves.refresh_key });
    expect(valido('LoginLogoutRequest', falso.f.chamadas[0].corpo)).toBe(true);
    expect(falso.f.acessos.has(chaves.access_key)).toBe(false);
    expect(await consulta('SELECT 1 FROM admin_sessoes')).toHaveLength(0);
    expect(await acoes()).toContain('logout');

    const dois = await entrar(a);
    falso.f.fora = true;
    const fora = await post(a, '/admin/sair', {}, dois.cabecalho);
    expect(fora.statusCode).toBe(302);
    expect(await consulta('SELECT 1 FROM admin_sessoes')).toHaveLength(0);
    // sem cookie: sair é inofensivo
    expect((await post(a, '/admin/sair', {})).statusCode).toBe(302);
    await a.close();
  });

  test('vínculo por e-mail: só na primeira vez e só com perfil ativo ainda sem vínculo; depois vale o id da conta, mesmo com e-mail novo', async () => {
    const a = await montar();
    await entrar(a, EDITOR);
    const idEditor = falso.f.contas.get(EDITOR)!.id;
    expect((await consulta('SELECT auth_user_id FROM admin_usuarios WHERE email = $1', [EDITOR]))[0].auth_user_id).toBe(idEditor);
    const vinculos = await consulta(`SELECT usuario_email, entidade, detalhes FROM auditoria WHERE acao = 'usuario.vinculado'`);
    expect(vinculos).toHaveLength(1);
    expect(vinculos[0]).toMatchObject({ usuario_email: EDITOR, entidade: 'admin_usuarios', detalhes: { por: 'email' } });
    await entrar(a, EDITOR); // segunda vez: sem novo vínculo
    expect(await acoes()).toEqual(['usuario.vinculado', 'login.ok', 'login.ok']);

    // a conta central mudou de e-mail (mesmo id): continua entrando, pelo id
    const conta = falso.f.contas.get(EDITOR)!;
    falso.f.contas.delete(EDITOR);
    falso.f.contas.set('editora.nova@afirmaevias.com.br', conta);
    expect((await post(a, '/admin/login', { email: 'editora.nova', senha: SENHA })).statusCode).toBe(302);
    // outra conta central com o e-mail ANTIGO do perfil já ligado não herda o perfil
    falso.conta(EDITOR, { senha: SENHA, acesso: true });
    expect((await post(a, '/admin/login', { email: EDITOR, senha: SENHA })).statusCode).toBe(401);
    expect((await consulta('SELECT auth_user_id FROM admin_usuarios WHERE email = $1', [EDITOR]))[0].auth_user_id).toBe(idEditor);
    await a.close();
  });

  test('duas primeiras entradas ao mesmo tempo da mesma pessoa: vincula uma vez só e as duas entram', async () => {
    const a = await montar();
    const rs = await Promise.all([post(a, '/admin/login', { email: EDITOR, senha: SENHA }), post(a, '/admin/login', { email: EDITOR, senha: SENHA })]);
    expect(rs.map((r) => r.statusCode)).toEqual([302, 302]);
    expect((await acoes()).filter((x) => x === 'usuario.vinculado')).toHaveLength(1);
    expect(await consulta('SELECT 1 FROM admin_sessoes')).toHaveLength(2);
    await a.close();
  });

  test('criar usuário do painel não grava senha: só o perfil (e-mail em minúsculas), com o aviso de que o RH libera o acesso', async () => {
    const a = await montar();
    const adm = await entrar(a);
    const tela = await get(a, '/admin/usuarios', adm.cabecalho);
    expect(tela.body).toContain('liberado pelo RH');
    expect(tela.body).not.toMatch(/name="senha"/);
    expect(tela.body).not.toContain('Senha provisória');

    const r = await post(a, '/admin/usuarios', { nome: 'Nova Pessoa', email: 'Nova.Pessoa@Afirmaevias.com.br', papel: 'editor', senha: 'senha-que-o-painel-deve-ignorar' }, adm.cabecalho);
    expect(r.statusCode).toBe(302);
    const aviso = decodeURIComponent(r.headers.location!.split('aviso=')[1]);
    expect(aviso).toBe('Perfil criado. O acesso ao painel é liberado pelo RH, na aba de sistemas da pessoa.');
    const [novo] = await consulta(`SELECT nome, email, papel, ativo, senha_hash, auth_user_id FROM admin_usuarios WHERE email = 'nova.pessoa@afirmaevias.com.br'`);
    expect(novo).toEqual({ nome: 'Nova Pessoa', email: 'nova.pessoa@afirmaevias.com.br', papel: 'editor', ativo: true, senha_hash: null, auth_user_id: null });
    const dump = JSON.stringify({ u: await consulta('SELECT * FROM admin_usuarios'), a: await consulta('SELECT * FROM auditoria') });
    expect(dump).not.toContain('senha-que-o-painel-deve-ignorar');
    // e-mail repetido (qualquer caixa) e dados ruins
    for (const [campos, msg] of [
      [{ nome: 'Outra', email: 'NOVA.pessoa@afirmaevias.com.br' }, 'já tem perfil'],
      [{ nome: '', email: 'x@afirmaevias.com.br' }, 'Escreva o nome'],
      [{ nome: 'X', email: 'sem-arroba' }, 'Confira o e-mail']
    ] as const) {
      const e = await post(a, '/admin/usuarios', campos, adm.cabecalho);
      expect(e.statusCode).toBe(400);
      expect(e.body).toContain(msg);
    }
    // editor não cria perfil
    const ed = await entrar(a, EDITOR);
    expect((await post(a, '/admin/usuarios', { nome: 'Y', email: 'y@afirmaevias.com.br' }, ed.cabecalho)).statusCode).toBe(403);
    await a.close();
  });

  test('requisição que altera algo só vale da própria origem (login e painel); GET e linha de comando seguem', async () => {
    const a = await montar();
    const dados = { email: ADMIN, senha: SENHA };
    const barradas: Record<string, string>[] = [{ 'sec-fetch-site': 'cross-site' }, { 'sec-fetch-site': 'same-site' }, { origin: 'https://invasor.example' }, { origin: 'null' }];
    for (const h of barradas) {
      falso.limpar();
      const r = await post(a, '/admin/login', dados, '', h);
      expect(r.statusCode, JSON.stringify(h)).toBe(403);
      expect(caminhos(), JSON.stringify(h)).toEqual([]);
    }
    const liberadas: Record<string, string>[] = [{ 'sec-fetch-site': 'same-origin' }, { 'sec-fetch-site': 'none' }, { origin: 'http://localhost:80', host: 'localhost' }, {}];
    for (const h of liberadas) {
      expect((await post(a, '/admin/login', dados, '', h)).statusCode, JSON.stringify(h)).toBe(302);
    }
    const { cabecalho } = await entrar(a);
    expect((await post(a, '/admin/sair', {}, cabecalho, { 'sec-fetch-site': 'cross-site' })).statusCode).toBe(403);
    expect(await consulta('SELECT 1 FROM admin_sessoes')).not.toHaveLength(0); // não saiu
    expect((await get(a, '/admin/usuarios', cabecalho)).statusCode).toBe(200);
    await a.close();
  });

  test('a senha, as chaves do sistema central e o identificador do cookie nunca aparecem em log, banco, auditoria nem resposta', async () => {
    const a = await montar();
    const respostas: string[] = [];
    const guardar = (r: { body: string; headers: Record<string, any> }) => respostas.push(r.body + JSON.stringify(r.headers.location ?? ''));
    guardar(await post(a, '/admin/login', { email: ADMIN, senha: SENHA + 'errada' }));
    guardar(await post(a, '/admin/login', { email: SEM_PERFIL, senha: SENHA }));
    falso.f.fora = true;
    guardar(await post(a, '/admin/login', { email: ADMIN, senha: SENHA }));
    falso.f.fora = false;
    const { cabecalho, id, resposta } = await entrar(a);
    guardar(resposta);
    guardar(await get(a, '/admin/usuarios', cabecalho));
    guardar(await post(a, '/admin/minha-senha', { senhaAtual: 'errada', senhaNova: SENHA_NOVA, senhaRepetida: SENHA_NOVA }, cabecalho));
    guardar(await post(a, '/admin/usuarios', { nome: 'N', email: 'n@afirmaevias.com.br', senha: SENHA }, cabecalho));
    const chaves = { ...falso.f.ultimoLogin! };
    const todasAsTabelas = (await consulta(`SELECT tablename FROM pg_tables WHERE schemaname = 'public'`)).map((t: any) => t.tablename);
    const dumpDoBanco = async () => {
      let texto = '';
      for (const t of todasAsTabelas) texto += JSON.stringify(await consulta(`SELECT * FROM "${t}"`));
      return texto;
    };
    let banco = await dumpDoBanco(); // com a sessão ainda viva (chaves cifradas, só o hash do identificador)
    expect(banco).toContain(sha256(id));
    guardar(await post(a, '/admin/minha-senha', { senhaAtual: SENHA, senhaNova: SENHA_NOVA, senhaRepetida: SENHA_NOVA }, cabecalho));
    banco += await dumpDoBanco();
    const log = logs.join('\n');
    expect(log.length).toBeGreaterThan(100); // o logger estava ligado e registrou as requisições
    for (const [rotulo, texto] of [['log', log], ['banco', banco], ['respostas', respostas.join('\n')]] as const) {
      for (const segredo of [SENHA, SENHA_NOVA, chaves.access_key, chaves.refresh_key, id]) expect(texto, `${rotulo}: ${segredo.slice(0, 12)}`).not.toContain(segredo);
    }
    // o corpo do 503 não carrega o motivo técnico
    expect(respostas.join('\n')).not.toMatch(/core_unavailable|dependency_contract|ErroAuth/);
    await a.close();
  });

  test('sessão de antes do login central (token em claro, cookie ae_sessao) e linha com chaves ilegíveis não entram; a limpeza as remove', async () => {
    const a = await montar();
    const [u] = await consulta('SELECT id FROM admin_usuarios WHERE email = $1', [ADMIN]);
    await dono.query(`INSERT INTO admin_sessoes (token, usuario_id, expira_em) VALUES ('token-em-claro-de-antes', $1, now() + interval '1 hour')`, [u.id]);
    const r = await get(a, '/admin/usuarios', 'ae_sessao=token-em-claro-de-antes');
    expect(r.statusCode).toBe(302);
    // o hash do identificador de uma linha SEM chaves cifradas também não vale
    const id = 'A'.repeat(43);
    await dono.query(`INSERT INTO admin_sessoes (token, usuario_id, expira_em) VALUES ($1, $2, now() + interval '1 hour')`, [sha256(id), u.id]);
    expect((await get(a, '/admin/usuarios', `${NOME_COOKIE}=${id}`)).statusCode).toBe(302);
    // chaves cifradas com OUTRA chave (SESSION_SECRET trocado no deploy): a sessão deixa de valer, sem erro
    const outro = 'B'.repeat(43);
    const estado = { auth_user_id: ID_A, email: ADMIN, auth_time: '', access_key: 'x'.repeat(32), access_expires_at: '', refresh_key: 'y'.repeat(32), session_expires_at: '' };
    await dono.query(`INSERT INTO admin_sessoes (token, usuario_id, auth_user_id, tokens_enc, expira_em) VALUES ($1, $2, $3, $4, now() + interval '1 hour')`, [sha256(outro), u.id, ID_A, cifrar(subchaveSessao('segredo-antigo'), estado)]);
    expect((await get(a, '/admin/usuarios', `${NOME_COOKIE}=${outro}`)).statusCode).toBe(302);
    expect(await consulta('SELECT 1 FROM admin_sessoes WHERE token = $1', [sha256(outro)])).toHaveLength(0);
    // identificador mal formado nem chega ao banco
    expect((await get(a, '/admin/usuarios', `${NOME_COOKIE}=curto`)).statusCode).toBe(302);
    expect(falso.f.chamadas).toEqual([]); // nada disso chegou ao sistema central

    await dono.query(`INSERT INTO admin_sessoes (token, usuario_id, expira_em) VALUES ('outro-em-claro', $1, now() + interval '1 hour')`, [u.id]);
    await ctx.limparSessoesExpiradas();
    expect((await consulta('SELECT token FROM admin_sessoes')).every((l: any) => l.token !== 'outro-em-claro' && l.token !== 'token-em-claro-de-antes')).toBe(true);
    expect(await consulta(`SELECT 1 FROM admin_sessoes WHERE tokens_enc IS NULL`)).toHaveLength(0);
    await a.close();
  });

  test('o login do painel nunca consulta nem compara hash local: conta com hash legado e senha "certa" localmente continua recusada se o sistema central recusa', async () => {
    const a = await montar();
    falso.f.contas.get(ADMIN)!.senha = 'a-senha-central-e-outra';
    const r = await post(a, '/admin/login', { email: ADMIN, senha: SENHA });
    expect(r.statusCode).toBe(401);
    expect((await consulta('SELECT senha_hash FROM admin_usuarios WHERE email = $1', [ADMIN]))[0].senha_hash).toBe('legado-nao-usar'); // intocado
    await a.close();
  });

  test('papéis do painel (17/12/2026): editor não vê relatos; admin vê até existir o comitê; o comitê só vê relatos, e abrir um relato fica na trilha', async () => {
    const COMITE = 'comite@afirmaevias.com.br';
    falso.conta(COMITE, { senha: SENHA, acesso: true });
    await dono.query(`INSERT INTO relatos_integridade (protocolo, titulo, relato) VALUES ('INT-TESTE-1', 'Título', 'Conteúdo do relato')`);
    const [{ id: relato }] = await consulta(`SELECT id FROM relatos_integridade WHERE protocolo = 'INT-TESTE-1'`);
    const a = await montar();
    try {
      const adm = await entrar(a);
      const ed = await entrar(a, EDITOR);
      // editor: dados sim, relatos nunca (lista, detalhe, CSV e menu)
      expect((await get(a, '/admin/dados/contatos', ed.cabecalho)).statusCode).toBe(200);
      for (const url of ['/admin/dados/relatos', `/admin/dados/relatos/${relato}`, '/admin/dados/relatos/exportar.csv'])
        expect((await get(a, url, ed.cabecalho)).statusCode, url).toBe(403);
      expect((await get(a, '/admin/dados/contatos', ed.cabecalho)).body).not.toContain('/admin/dados/relatos');
      // admin, sem comitê cadastrado: vê os relatos (para não ficarem sem ninguém)
      expect((await get(a, '/admin/dados/relatos', adm.cabecalho)).statusCode).toBe(200);
      expect((await get(a, `/admin/dados/relatos/${relato}`, adm.cabecalho)).statusCode).toBe(200);
      expect((await consulta(`SELECT count(*)::int n FROM auditoria WHERE acao = 'registro.aberto' AND entidade_id = $1`, [String(relato)]))[0].n).toBe(1);
      // admin cadastra o comitê: a partir daí os relatos são só dele
      expect((await post(a, '/admin/usuarios', { nome: 'Comitê', email: COMITE, papel: 'integridade' }, adm.cabecalho)).statusCode).toBe(302);
      expect((await consulta(`SELECT papel FROM admin_usuarios WHERE email = $1`, [COMITE]))[0].papel).toBe('integridade');
      expect((await get(a, '/admin/dados/relatos', adm.cabecalho)).statusCode).toBe(403);
      expect((await get(a, '/admin/dados/contatos', adm.cabecalho)).statusCode).toBe(200);
      const cm = await entrar(a, COMITE);
      const inicio = await get(a, '/admin', cm.cabecalho);
      expect(inicio.statusCode).toBe(302);
      expect(inicio.headers.location).toBe('/admin/dados/relatos');
      const lista = await get(a, '/admin/dados/relatos', cm.cabecalho);
      expect(lista.statusCode).toBe(200);
      expect(lista.body).not.toContain('/admin/dados/contatos');
      for (const url of ['/admin/dados/contatos', '/admin/dados/candidaturas', '/admin/dados/lgpd', '/admin/auditoria', '/admin/eliminacoes-comercial', `/admin/dados/candidaturas/${randomUUID()}/arquivo`])
        expect((await get(a, url, cm.cabecalho)).statusCode, url).toBe(403);
      expect((await get(a, '/admin/usuarios', cm.cabecalho)).statusCode).toBe(200);
      // comitê inativo: os relatos voltam ao admin
      await dono.query(`UPDATE admin_usuarios SET ativo = false WHERE email = $1`, [COMITE]);
      expect((await get(a, '/admin/dados/relatos', adm.cabecalho)).statusCode).toBe(200);
    } finally {
      await a.close();
    }
  });
});

/** variante do beforeEach para o teste que monta vários sistemas centrais em sequência */
function beforeEachFalso() {
  falso = criarAuthFalso();
  for (const email of [ADMIN, EDITOR, INATIVO, SEM_PERFIL]) falso.conta(email, { senha: SENHA, acesso: true });
  falso.conta(SEM_ACESSO, { senha: SENHA, acesso: false });
}
