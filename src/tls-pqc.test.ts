// TLS pós-quântico (docs/CRIPTOGRAFIA-PQC.md): troca de chaves híbrida X25519MLKEM768 (FIPS 203 + draft-ietf-tls-ecdhe-mlkem)
// e só TLS 1.3 no mTLS interno. Servidor e cliente vêm do código real: o listener do feed do RH montado por
// lerConfigIntegracao + construirIntegracao, e o transporteMtls (conexão 1 → Comercial e chamadas ao AUTH).
// CA privada gerada na hora com openssl; pula se o openssl não existir. Não precisa de Postgres.
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import https from 'node:https';
import tls from 'node:tls';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import type { AddressInfo } from 'node:net';
import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { GRUPOS_TLS, TLS_INTERNO } from './tls-pqc.js';
import { construirIntegracao, lerConfigIntegracao } from './integracao-servidor.js';
import { transporteMtls } from './comercial.js';

const temOpenssl = (() => {
  try {
    execFileSync('openssl', ['version'], { stdio: 'pipe' });
    return true;
  } catch {
    return false;
  }
})();

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'site-pqc-'));
const ssl = (args: string[]) => execFileSync('openssl', args, { cwd: dir, stdio: 'pipe' });
const ler = (n: string) => fs.readFileSync(path.join(dir, n));
const caminho = (n: string) => path.join(dir, n);

function emitir(nome: string, san: string) {
  fs.writeFileSync(caminho(`${nome}.ext`), `subjectAltName=${san}\n`);
  ssl(['req', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:P-256', '-nodes', '-keyout', `${nome}.key`, '-out', `${nome}.csr`, '-subj', `/CN=${nome}`]);
  ssl(['x509', '-req', '-in', `${nome}.csr`, '-CA', 'ca.crt', '-CAkey', 'ca.key', '-CAcreateserial', '-out', `${nome}.crt`, '-days', '2', '-extfile', `${nome}.ext`]);
}

/** Servidor mTLS de teste (o "Comercial"/"AUTH") com opções TLS restritas; responde 201 com JSON. */
async function servidorRestrito(opcoes: tls.TlsOptions) {
  const srv = https.createServer({ key: ler('srv.key'), cert: ler('srv.crt'), ca: ler('ca.crt'), requestCert: true, rejectUnauthorized: true, ...opcoes }, (_req, res) => {
    res.writeHead(201, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: true }));
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  return { url: new URL(`https://localhost:${(srv.address() as AddressInfo).port}/`), fechar: () => new Promise<void>((r) => srv.close(() => r())) };
}

let feed: FastifyInstance | undefined;
let portaFeed = 0;
const avisos: string[] = [];

beforeAll(async () => {
  if (!temOpenssl) return;
  ssl(['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:P-256', '-nodes', '-keyout', 'ca.key', '-out', 'ca.crt', '-subj', '/CN=CA de teste', '-days', '2', '-addext', 'basicConstraints=critical,CA:TRUE']);
  emitir('srv', 'DNS:localhost,IP:127.0.0.1');
  emitir('coletor', 'URI:urn:aevias:service:rh-collector');
  emitir('site', 'URI:urn:aevias:service:institucional-api');
  // as opções https vêm do código real que lê o ambiente (as mesmas da produção)
  const cfg = lerConfigIntegracao(
    {
      INTEGRACAO_PORT: '9557',
      INTEGRACAO_TLS_CERT: caminho('srv.crt'),
      INTEGRACAO_TLS_KEY: caminho('srv.key'),
      INTEGRACAO_MTLS_CA: caminho('ca.crt'),
      INTEGRACAO_AUTH_URL: 'https://auth.fixture.invalid',
      INTEGRACAO_CLIENT_CERT: caminho('site.crt'),
      INTEGRACAO_CLIENT_KEY: caminho('site.key')
    },
    (m) => avisos.push(m)
  );
  if (!cfg) throw new Error(`configuração do feed recusada: ${avisos.join('; ')}`);
  // o handshake não toca no banco: o pool só seria usado por uma rota do feed
  feed = construirIntegracao({} as Pool, { https: cfg.https, chaveCursor: 'c'.repeat(32) });
  await feed.listen({ port: 0, host: '127.0.0.1' });
  portaFeed = (feed.server.address() as AddressInfo).port;
}, 60_000);

afterAll(async () => {
  await feed?.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

/** Handshake cru com o listener do feed (certificado do coletor do RH); devolve o grupo e a versão negociados. */
const handshake = (extra: tls.ConnectionOptions) =>
  new Promise<{ grupo?: string; versao: string | null }>((resolver, rejeitar) => {
    const s = tls.connect({ host: '127.0.0.1', port: portaFeed, servername: 'localhost', ca: ler('ca.crt'), cert: ler('coletor.crt'), key: ler('coletor.key'), ...extra }, () => {
      const r = { grupo: (s.getEphemeralKeyInfo() as { name?: string } | null)?.name, versao: s.getProtocol() };
      s.end();
      resolver(r);
    });
    s.once('error', rejeitar);
  });

describe.skipIf(!temOpenssl)('TLS pós-quântico (híbrido ML-KEM) no mTLS interno', () => {
  test('o helper põe o híbrido primeiro, com X25519/P-256 de reserva, e exige TLS 1.3', () => {
    expect(GRUPOS_TLS.split(':')).toEqual(['X25519MLKEM768', 'X25519', 'P-256']);
    expect(TLS_INTERNO).toEqual({ ecdhCurve: GRUPOS_TLS, minVersion: 'TLSv1.3' });
    expect(avisos).toEqual([]);
  });

  test('o listener do feed do RH negocia X25519MLKEM768 em TLS 1.3 com um cliente que usa o helper', async () => {
    expect(await handshake({ ...TLS_INTERNO })).toEqual({ grupo: 'X25519MLKEM768', versao: 'TLSv1.3' });
  });

  test('o listener do feed recusa cliente que só fala TLS 1.2', async () => {
    await expect(handshake({ maxVersion: 'TLSv1.2' })).rejects.toBeTruthy();
  });

  test('o listener aceita par ainda clássico (só X25519) durante a troca: a reserva funciona', async () => {
    expect(await handshake({ ecdhCurve: 'X25519' })).toEqual({ grupo: 'X25519', versao: 'TLSv1.3' });
  });

  test('o transporte mTLS (conexão 1 e AUTH) fecha com servidor só híbrido e recusa servidor só TLS 1.2 (vira null)', async () => {
    const soHibrido = await servidorRestrito({ ecdhCurve: 'X25519MLKEM768', minVersion: 'TLSv1.3' });
    const tls12 = await servidorRestrito({ maxVersion: 'TLSv1.2' });
    try {
      const credenciais = { ca: ler('ca.crt'), cert: ler('site.crt'), key: ler('site.key') };
      expect(await transporteMtls({ url: soHibrido.url, ...credenciais }, 5000)('POST', '/x', { a: 1 })).toEqual({ status: 201, corpo: { ok: true } });
      expect(await transporteMtls({ url: tls12.url, ...credenciais }, 5000)('POST', '/x', { a: 1 })).toEqual({ status: null });
    } finally {
      await soHibrido.fechar();
      await tls12.fechar();
    }
  });
});
