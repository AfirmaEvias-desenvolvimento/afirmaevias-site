// Porta só pela Cloudflare (src/origem.ts): desligada sem segredo, recusa sem o cabeçalho, deixa passar com ele e respeita os isentos.
import { test } from 'vitest';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import { exigirOrigemCloudflare, origemConfere } from './origem.js';

const SEGREDO = 'segredo-de-teste-com-mais-de-24-caracteres';
async function app(env: NodeJS.ProcessEnv) {
  const a = Fastify();
  exigirOrigemCloudflare(a, env);
  a.get('/', async () => 'home');
  a.get('/health', async () => ({ ok: true }));
  a.get('/health/live', async () => ({ status: 'live' }));
  a.get('/api/wallpaper/usuarios', async () => ({ n: 1 }));
  return a;
}

test('sem ORIGEM_CF_SEGREDO (ou curto) nada muda', async () => {
  for (const env of [{}, { ORIGEM_CF_SEGREDO: 'curto' }]) {
    const a = await app(env);
    assert.equal((await a.inject({ url: '/' })).statusCode, 200);
    await a.close();
  }
});

test('ligada: sem o cabeçalho ou com valor errado dá 403; com o segredo passa', async () => {
  const a = await app({ ORIGEM_CF_SEGREDO: SEGREDO });
  assert.equal((await a.inject({ url: '/' })).statusCode, 403);
  assert.equal((await a.inject({ url: '/?x=1', headers: { 'x-origem-cf': 'errado' } })).statusCode, 403);
  assert.equal((await a.inject({ url: '/', headers: { 'x-origem-cf': SEGREDO + 'x' } })).statusCode, 403);
  assert.equal((await a.inject({ url: '/', headers: { 'x-origem-cf': SEGREDO } })).statusCode, 200);
  await a.close();
});

test('ligada: healthchecks e o endpoint do Painel Infra ficam isentos', async () => {
  const a = await app({ ORIGEM_CF_SEGREDO: SEGREDO });
  for (const url of ['/health', '/health/live', '/api/wallpaper/usuarios', '/health?x=1']) assert.equal((await a.inject({ url })).statusCode, 200, url);
  await a.close();
});

test('modo observar: nunca recusa e só diz sim/nao, sem revelar o segredo', async () => {
  const a = await app({ ORIGEM_CF_SEGREDO: SEGREDO, ORIGEM_CF_OBSERVAR: '1' });
  const sem = await a.inject({ url: '/' });
  const com = await a.inject({ url: '/', headers: { 'x-origem-cf': SEGREDO } });
  assert.equal(sem.statusCode, 200);
  assert.equal(sem.headers['x-origem-cf-visto'], 'nao');
  assert.equal(com.headers['x-origem-cf-visto'], 'sim');
  assert.doesNotMatch(JSON.stringify(com.headers), new RegExp(SEGREDO));
  await a.close();
});

test('origemConfere: comparação segura e tipos estranhos', () => {
  assert.equal(origemConfere(SEGREDO, SEGREDO), true);
  assert.equal(origemConfere(SEGREDO, [SEGREDO]), true);
  for (const v of [undefined, '', 42, 'x', SEGREDO.toUpperCase()]) assert.equal(origemConfere(SEGREDO, v), false);
});
