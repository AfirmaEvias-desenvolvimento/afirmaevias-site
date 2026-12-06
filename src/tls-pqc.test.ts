// TLS pós-quântico (docs/CRIPTOGRAFIA-PQC.md), C24 (06/12/2026): mTLS interno com certificados ML-DSA-65 (FIPS 204, RFC 9881)
// e SÓ a troca de chaves híbrida X25519MLKEM768 (FIPS 203 + draft-ietf-tls-ecdhe-mlkem), sem reserva clássica e sem TLS 1.2.
// Servidor e cliente vêm do código real: o listener do feed do RH montado por lerConfigIntegracao + construirIntegracao, e o
// transporteMtls (conexão 1 → Comercial e chamadas ao AUTH). A conferência da configuração (lerConfigComercial /
// lerConfigIntegracao) é provada com a CA em DOIS PEM (RSA antiga + ML-DSA nova) da fase F1 da troca.
// Sem o executável openssl (o CI usa Ubuntu com OpenSSL 3.0): as duas PKIs (ML-DSA-65 nova e RSA-2048 antiga) vêm do gerador do
// bundle do AUTH vendorizado (pki-teste.ts). Não precisa de Postgres.
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import https from 'node:https';
import tls from 'node:tls';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { X509Certificate } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { GRUPOS_TLS_INTERNO, TLS_INTERNO } from './tls-pqc.js';
import { construirIntegracao, lerConfigIntegracao } from './integracao-servidor.js';
import { lerConfigComercial, transporteMtls } from './comercial.js';
import { separarPem } from './pki.js';
import { gerador, type Material } from './pki-teste.js';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'site-pqc-'));
const gravar = (nome: string, texto: string) => {
  const f = path.join(dir, nome);
  fs.writeFileSync(f, texto);
  return f;
};

let m: Record<string, Material> = {};
let caNova = '';
let caDupla = '';
let feed: FastifyInstance | undefined;
let portaFeed = 0;
const avisos: string[] = [];

/** Ambiente do feed do RH como na Railway (arquivos de /tmp/arq), com a CA dupla da fase F1. */
const envFeed = (extra: Record<string, string> = {}) => ({
  INTEGRACAO_PORT: '9557',
  INTEGRACAO_TLS_CERT: gravar('srv.crt', m.srv.cert),
  INTEGRACAO_TLS_KEY: gravar('srv.key', m.srv.key),
  INTEGRACAO_MTLS_CA: gravar('ca-dupla.crt', caDupla),
  INTEGRACAO_AUTH_URL: 'https://auth.fixture.invalid',
  INTEGRACAO_CLIENT_CERT: gravar('site.crt', m.site.cert),
  INTEGRACAO_CLIENT_KEY: gravar('site.key', m.site.key),
  ...extra
});

async function subirFeed(env: Record<string, string>) {
  const cfg = lerConfigIntegracao(env, (a) => avisos.push(a));
  if (!cfg) throw new Error(`configuração do feed recusada: ${avisos.join('; ')}`);
  // o handshake não toca no banco: o pool só seria usado por uma rota do feed
  const app = construirIntegracao({} as Pool, { https: cfg.https, chaveCursor: 'c'.repeat(32) });
  await app.listen({ port: 0, host: '127.0.0.1' });
  return { app, porta: (app.server.address() as AddressInfo).port };
}

const RSA = { algorithm: 'rsa-2048', days: 2 } as const; // PKI de antes do C24, só para provar a troca

beforeAll(async () => {
  const nova = gerador.localCertificateAuthority({ days: 2, commonName: 'CA ML-DSA de teste' });
  const antiga = gerador.localCertificateAuthority({ commonName: 'CA RSA de teste', ...RSA });
  const intrusa = gerador.localCertificateAuthority({ days: 2, commonName: 'CA intrusa' });
  const ecdsa = gerador.localCertificateAuthority({ days: 2, commonName: 'CA ECDSA de teste', algorithm: 'ecdsa-p256' });
  m = {
    ecdsa,
    siteEcdsa: gerador.issueCertificate(ecdsa, { serviceId: 'institucional-api', days: 2, algorithm: 'ecdsa-p256' }),
    nova,
    antiga,
    srv: gerador.issueCertificate(nova, { serviceId: 'institucional', server: true, days: 2 }),
    srvRsa: gerador.issueCertificate(antiga, { serviceId: 'institucional', server: true, ...RSA }),
    coletor: gerador.issueCertificate(nova, { serviceId: 'rh-collector', days: 2 }),
    coletorRsa: gerador.issueCertificate(antiga, { serviceId: 'rh-collector', ...RSA }),
    coletorIntruso: gerador.issueCertificate(intrusa, { serviceId: 'rh-collector', days: 2 }),
    site: gerador.issueCertificate(nova, { serviceId: 'institucional-api', days: 2 }),
    siteRsa: gerador.issueCertificate(antiga, { serviceId: 'institucional-api', ...RSA }),
    siteMlDsaDaRsa: gerador.issueCertificate(antiga, { serviceId: 'institucional-api', days: 2 }), // folha nova assinada pela CA antiga
    siteIntruso: gerador.issueCertificate(intrusa, { serviceId: 'institucional-api', days: 2 })
  };
  caNova = nova.cert;
  caDupla = antiga.cert + nova.cert; // F1: a mesma variável _CA com as duas CAs
  const f = await subirFeed(envFeed());
  feed = f.app;
  portaFeed = f.porta;
}, 60_000);

afterAll(async () => {
  await feed?.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

/** Handshake cru com um listener (cliente = folha pedida); devolve grupo, versão e o algoritmo da chave do servidor. */
const handshake = (porta: number, cliente: Material, extra: tls.ConnectionOptions = {}, ca = caDupla) =>
  new Promise<{ grupo?: string; versao: string | null; chaveServidor?: string }>((resolver, rejeitar) => {
    const s = tls.connect({ host: '127.0.0.1', port: porta, servername: 'localhost', ca, cert: cliente.cert, key: cliente.key, ...TLS_INTERNO, ...extra }, () => {
      const r = {
        grupo: (s.getEphemeralKeyInfo() as { name?: string } | null)?.name,
        versao: s.getProtocol(),
        chaveServidor: s.getPeerX509Certificate()?.publicKey.asymmetricKeyType
      };
      // TLS 1.3: o servidor só recusa o certificado do cliente DEPOIS do handshake do cliente; espera um instante pelo alerta
      const t = setTimeout(() => {
        s.end();
        resolver(r);
      }, 150);
      s.once('error', (e) => {
        clearTimeout(t);
        rejeitar(e);
      });
    });
    s.once('error', rejeitar);
  });

/** GET /health/live no listener do feed, como faria o coletor do RH. */
const saude = (porta: number, cliente: Material, ca = caDupla) =>
  new Promise<number>((resolver, rejeitar) => {
    const req = https.request(
      { host: '127.0.0.1', port: porta, path: '/health/live', ca, cert: cliente.cert, key: cliente.key, ...TLS_INTERNO, rejectUnauthorized: true, agent: false },
      (res) => {
        res.resume();
        resolver(res.statusCode!);
      }
    );
    req.on('error', rejeitar);
    req.end();
  });

/** Servidor mTLS de teste (o "Comercial"/"AUTH") com opções TLS restritas; responde 201 e guarda o certificado do cliente. */
async function servidorRestrito(cert: Material, opcoes: tls.TlsOptions, ca = caDupla) {
  const vistos: { san?: string; chave?: string }[] = [];
  const srv = https.createServer({ key: cert.key, cert: cert.cert, ca, requestCert: true, rejectUnauthorized: true, ...opcoes }, (req, res) => {
    const x = (req.socket as tls.TLSSocket).getPeerX509Certificate();
    vistos.push({ san: x?.subjectAltName, chave: x?.publicKey.asymmetricKeyType });
    res.writeHead(201, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: true }));
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  return { url: new URL(`https://localhost:${(srv.address() as AddressInfo).port}/`), vistos, fechar: () => new Promise<void>((r) => srv.close(() => r())) };
}

const SO_HIBRIDO = { ecdhCurve: 'X25519MLKEM768', minVersion: 'TLSv1.3' } as const;
const enviar = (url: URL, cliente: Material, ca = caDupla) => transporteMtls({ url, ca: Buffer.from(ca), cert: Buffer.from(cliente.cert), key: Buffer.from(cliente.key) }, 5000)('POST', '/x', { a: 1 });

test('o helper deixa só o híbrido X25519MLKEM768 e exige TLS 1.3 no mTLS interno (sem reserva clássica desde o C24)', () => {
  expect(GRUPOS_TLS_INTERNO).toBe('X25519MLKEM768');
  expect(TLS_INTERNO).toEqual({ ecdhCurve: 'X25519MLKEM768', minVersion: 'TLSv1.3' });
});

describe('C24: mTLS interno com ML-DSA-65 e só X25519MLKEM768', () => {
  test('a configuração do feed com a CA dupla e folhas ML-DSA sobe sem aviso', () => {
    expect(gerador.KEY_ALGORITHM).toBe('ml-dsa-65');
    expect(new X509Certificate(m.srv.cert).publicKey.asymmetricKeyType).toBe('ml-dsa-65');
    expect(new X509Certificate(m.srvRsa.cert).publicKey.asymmetricKeyType).toBe('rsa');
    expect(separarPem(caDupla)).toHaveLength(2);
    expect(avisos).toEqual([]);
  });

  test('(i) ponta a ponta ML-DSA-65: o listener do feed negocia X25519MLKEM768 em TLS 1.3 e responde ao coletor ML-DSA', async () => {
    expect(await handshake(portaFeed, m.coletor)).toEqual({ grupo: 'X25519MLKEM768', versao: 'TLSv1.3', chaveServidor: 'ml-dsa-65' });
    expect(await saude(portaFeed, m.coletor)).toBe(200);
  });

  test('(i) ponta a ponta ML-DSA-65: o transporte mTLS (conexão 1 e AUTH) apresenta institucional-api ML-DSA a servidor só híbrido', async () => {
    const srv = await servidorRestrito(m.srv, SO_HIBRIDO);
    try {
      expect(await enviar(srv.url, m.site)).toEqual({ status: 201, corpo: { ok: true } });
      expect(srv.vistos).toEqual([{ san: 'URI:urn:aevias:service:institucional-api', chave: 'ml-dsa-65' }]);
    } finally {
      await srv.fechar();
    }
  });

  test('(ii) cliente que só oferece X25519 (ou só P-256) é recusado no listener do feed', async () => {
    await expect(handshake(portaFeed, m.coletor, { ecdhCurve: 'X25519' })).rejects.toBeTruthy();
    await expect(handshake(portaFeed, m.coletor, { ecdhCurve: 'P-256' })).rejects.toBeTruthy();
  });

  test('(ii) o transporte mTLS recusa servidor que só aceita troca de chaves clássica (vira null, o lead fica na fila)', async () => {
    const classico = await servidorRestrito(m.srv, { ecdhCurve: 'X25519:P-256' });
    try {
      expect(await enviar(classico.url, m.site)).toEqual({ status: null });
      expect(classico.vistos).toEqual([]);
    } finally {
      await classico.fechar();
    }
  });

  test('(iii) TLS 1.2 é recusado: cliente só TLS 1.2 no listener e servidor só TLS 1.2 para o transporte', async () => {
    await expect(handshake(portaFeed, m.coletor, { minVersion: 'TLSv1.2', maxVersion: 'TLSv1.2', ecdhCurve: 'X25519MLKEM768:X25519:P-256' })).rejects.toBeTruthy();
    const tls12 = await servidorRestrito(m.srv, { maxVersion: 'TLSv1.2' });
    try {
      expect(await enviar(tls12.url, m.site)).toEqual({ status: null });
    } finally {
      await tls12.fechar();
    }
  });

  test('(iv) configuração da conexão 1: CA com dois PEM aceita a folha de qualquer uma; folha de outra CA ou chave trocada desliga com aviso', () => {
    const lidos: string[] = [];
    const ler = (cert: Material, ca = caDupla, key = cert.key) =>
      lerConfigComercial(
        { COMERCIAL_API_URL: 'https://comercial:9555', COMERCIAL_MTLS_CA: gravar('c-ca.crt', ca), COMERCIAL_MTLS_CERT: gravar('c.crt', cert.cert), COMERCIAL_MTLS_KEY: gravar('c.key', key) },
        (a) => lidos.push(a)
      );
    expect(ler(m.site)).not.toBeNull(); // F2/F3: folha ML-DSA
    expect(ler(m.siteRsa)).not.toBeNull(); // F1: folha RSA ainda válida
    expect(ler(m.siteMlDsaDaRsa)).not.toBeNull(); // folha ML-DSA assinada pela CA antiga
    expect(ler(m.siteEcdsa, m.ecdsa.cert + caNova)).not.toBeNull(); // ECDSA também passa: nada fixa o algoritmo
    expect(lidos).toEqual([]);
    expect(ler(m.siteRsa, caNova)).toBeNull(); // F3 sem trocar a folha
    expect(ler(m.siteIntruso)).toBeNull();
    expect(ler(m.site, caDupla, m.siteRsa.key)).toBeNull();
    expect(lidos).toEqual([
      'integração com o Comercial desligada: COMERCIAL_MTLS_CERT não foi emitido por nenhuma CA de COMERCIAL_MTLS_CA',
      'integração com o Comercial desligada: COMERCIAL_MTLS_CERT não foi emitido por nenhuma CA de COMERCIAL_MTLS_CA',
      'integração com o Comercial desligada: COMERCIAL_MTLS_KEY não é a chave de COMERCIAL_MTLS_CERT'
    ]);
  });

  test('(iv) configuração do feed: CA dupla aceita a identidade RSA (via COMERCIAL_MTLS_*); par de servidor trocado ou identidade intrusa desligam', () => {
    const lidos: string[] = [];
    const ler = (extra: Record<string, string>) => lerConfigIntegracao(envFeed(extra), (a) => lidos.push(a));
    const semCliente = { INTEGRACAO_CLIENT_CERT: '', INTEGRACAO_CLIENT_KEY: '' };
    const rsa = { ...semCliente, COMERCIAL_MTLS_CERT: gravar('rsa.crt', m.siteRsa.cert), COMERCIAL_MTLS_KEY: gravar('rsa.key', m.siteRsa.key) };
    expect(ler(rsa)).not.toBeNull();
    expect(ler({ INTEGRACAO_TLS_CERT: gravar('srv-rsa.crt', m.srvRsa.cert), INTEGRACAO_TLS_KEY: gravar('srv-rsa.key', m.srvRsa.key) })).not.toBeNull();
    expect(lidos).toEqual([]);
    expect(ler({ INTEGRACAO_TLS_KEY: gravar('srv-rsa.key', m.srvRsa.key) })).toBeNull();
    expect(ler({ ...semCliente, COMERCIAL_MTLS_CERT: gravar('intruso.crt', m.siteIntruso.cert), COMERCIAL_MTLS_KEY: gravar('intruso.key', m.siteIntruso.key) })).toBeNull();
    expect(lidos).toEqual([
      'feed do RH desligado: INTEGRACAO_TLS_KEY não é a chave de INTEGRACAO_TLS_CERT',
      'feed do RH desligado: COMERCIAL_MTLS_CERT não foi emitido por nenhuma CA de INTEGRACAO_MTLS_CA'
    ]);
  });

  test('(iv) handshake: o listener com a CA dupla aceita coletor RSA e coletor ML-DSA e recusa coletor de outra CA', async () => {
    expect(await saude(portaFeed, m.coletorRsa)).toBe(200);
    expect(await saude(portaFeed, m.coletor)).toBe(200);
    await expect(saude(portaFeed, m.coletorIntruso)).rejects.toBeTruthy();
  });

  test('(iv) handshake: listener ainda com certificado RSA (F1) é aceito por quem confia na CA dupla; quem só confia na nova recusa', async () => {
    const f = await subirFeed(envFeed({ INTEGRACAO_TLS_CERT: gravar('srv-rsa.crt', m.srvRsa.cert), INTEGRACAO_TLS_KEY: gravar('srv-rsa.key', m.srvRsa.key) }));
    try {
      expect(await handshake(f.porta, m.coletor)).toEqual({ grupo: 'X25519MLKEM768', versao: 'TLSv1.3', chaveServidor: 'rsa' });
      expect(await saude(f.porta, m.coletor)).toBe(200);
      await expect(saude(f.porta, m.coletor, caNova)).rejects.toBeTruthy();
    } finally {
      await f.app.close();
    }
  });

  test('(iv) handshake: o transporte com a CA dupla fecha com servidor RSA e com servidor ML-DSA, com folha RSA ou ML-DSA', async () => {
    const rsa = await servidorRestrito(m.srvRsa, SO_HIBRIDO);
    const novo = await servidorRestrito(m.srv, SO_HIBRIDO);
    try {
      expect(await enviar(rsa.url, m.site)).toEqual({ status: 201, corpo: { ok: true } });
      expect(await enviar(novo.url, m.siteRsa)).toEqual({ status: 201, corpo: { ok: true } });
      expect(novo.vistos).toEqual([{ san: 'URI:urn:aevias:service:institucional-api', chave: 'rsa' }]);
      expect(await enviar(novo.url, m.site, caNova)).toEqual({ status: 201, corpo: { ok: true } }); // F3
      expect(await enviar(rsa.url, m.site, caNova)).toEqual({ status: null }); // servidor sem trocar a folha depois do F3
    } finally {
      await rsa.fechar();
      await novo.fechar();
    }
  });
});
