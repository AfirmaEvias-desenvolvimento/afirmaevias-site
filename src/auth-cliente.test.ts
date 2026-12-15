// Login do painel pelo sistema central de contas: cliente (contrato C14), configuração do ambiente, sessão cifrada, proteção
// contra requisição forjada e a garantia de que NÃO existe mais nenhum caminho que compare senha localmente. mTLS de verdade
// (servidor HTTPS que exige o certificado `institucional-api`, ML-DSA-65 e só X25519MLKEM768). Não precisa de Postgres.
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import https from 'node:https';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { ErroAuth, type RespostaChamada, chamadorMtls, criarServicosAuth, ipParaAuth, lerConfigAuth, mapearFalha } from './auth-cliente.js';
import { ID_SESSAO, SESSAO_MAX_S, cifrar, decifrar, novoIdSessao, sha256, subchaveSessao, type EstadoSessao } from './auth-sessao.js';
import { criarAuthFalso } from './auth-falso-teste.js';
import { TLS_INTERNO } from './tls-pqc.js';
import { gerador, type Material } from './pki-teste.js';
import { valido } from './integracao-contrato.js';

const SENHA = 'Senha-Ficticia-Que-Nao-Pode-Vazar-4417';
const EMAIL = 'gustavo.rocha@afirmaevias.com.br';
const IP = '203.0.113.7';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'site-auth-cli-'));
const gravar = (nome: string, texto: string) => {
  const f = path.join(dir, nome);
  fs.writeFileSync(f, texto);
  return f;
};

let m: Record<string, Material> = {};
let falso = criarAuthFalso();
let servidor: https.Server;
let url = '';
const vistos: { san?: string; caminho?: string }[] = [];

beforeAll(async () => {
  const ca = gerador.localCertificateAuthority({ days: 2, commonName: 'CA de teste' });
  const intrusa = gerador.localCertificateAuthority({ days: 2, commonName: 'CA intrusa' });
  m = {
    ca,
    srv: gerador.issueCertificate(ca, { serviceId: 'auth', server: true, days: 2 }),
    site: gerador.issueCertificate(ca, { serviceId: 'institucional-api', days: 2 }),
    siteFeed: gerador.issueCertificate(ca, { serviceId: 'institucional-api', days: 2 }),
    intruso: gerador.issueCertificate(intrusa, { serviceId: 'institucional-api', days: 2 })
  };
  // o "AUTH": exige certificado de cliente, só TLS 1.3 com o híbrido (TLS_INTERNO) e responde pelo servidor falso
  servidor = https.createServer({ key: m.srv.key, cert: m.srv.cert, ca: m.ca.cert, requestCert: true, rejectUnauthorized: true, ...TLS_INTERNO }, (req, res) => {
    const partes: Buffer[] = [];
    req.on('data', (p) => partes.push(p));
    req.on('end', async () => {
      const x = (req.socket as any).getPeerX509Certificate?.();
      vistos.push({ san: x?.subjectAltName, caminho: req.url });
      const r = await falso.chamar(req.url!, JSON.parse(Buffer.concat(partes).toString() || '{}'), 5000);
      res.writeHead(r.status ?? 500, { 'content-type': 'application/json' });
      res.end(JSON.stringify(r.corpo ?? {}));
    });
  });
  await new Promise<void>((r) => servidor.listen(0, '127.0.0.1', r));
  url = `https://localhost:${(servidor.address() as AddressInfo).port}`;
}, 60_000);

afterAll(async () => {
  await new Promise<void>((r) => servidor.close(() => r()));
  fs.rmSync(dir, { recursive: true, force: true });
});

/** Ambiente como na Railway: o do COMERCIAL (identidade institucional-api) mais a URL do sistema central. */
const envBase = (extra: Record<string, string> = {}) => ({
  AUTH_INTERNAL_URL: url,
  COMERCIAL_MTLS_CA: gravar('ca.crt', m.ca.cert),
  COMERCIAL_MTLS_CERT: gravar('site.crt', m.site.cert),
  COMERCIAL_MTLS_KEY: gravar('site.key', m.site.key),
  ...extra
});

describe('configuração: AUTH_INTERNAL_URL e a identidade institucional-api já usada pelo site', () => {
  test('com a URL e os COMERCIAL_MTLS_*: lê tudo, sem aviso', () => {
    const avisos: string[] = [];
    const cfg = lerConfigAuth(envBase(), (a) => avisos.push(a));
    expect(avisos).toEqual([]);
    expect(cfg?.url.origin).toBe(new URL(url).origin);
    expect(cfg?.ca.length).toBeGreaterThan(0);
  });

  test('INTEGRACAO_* tem preferência sobre COMERCIAL_MTLS_*; INTEGRACAO_AUTH_URL serve de reserva da URL', () => {
    const avisos: string[] = [];
    // só os INTEGRACAO_* (CA, certificado e chave do feed) e a URL pela variável do feed
    const cfg = lerConfigAuth(
      {
        INTEGRACAO_AUTH_URL: url,
        INTEGRACAO_MTLS_CA: gravar('ca2.crt', m.ca.cert),
        INTEGRACAO_CLIENT_CERT: gravar('feed.crt', m.siteFeed.cert),
        INTEGRACAO_CLIENT_KEY: gravar('feed.key', m.siteFeed.key)
      },
      (a) => avisos.push(a)
    );
    expect(avisos).toEqual([]);
    expect(cfg?.cert.toString()).toBe(m.siteFeed.cert);
    // com os dois conjuntos presentes, os INTEGRACAO_* mandam (e AUTH_INTERNAL_URL manda na URL)
    const ambos = lerConfigAuth(envBase({ INTEGRACAO_CLIENT_CERT: gravar('feed2.crt', m.siteFeed.cert), INTEGRACAO_CLIENT_KEY: gravar('feed2.key', m.siteFeed.key), INTEGRACAO_AUTH_URL: 'https://outro.invalid' }), (a) => avisos.push(a));
    expect(ambos?.cert.toString()).toBe(m.siteFeed.cert);
    expect(ambos?.url.origin).toBe(new URL(url).origin);
  });

  test('desligado (null) e com aviso, sem conteúdo de arquivo, quando falta ou está inválido; nunca lança', () => {
    const avisos: string[] = [];
    const aviso = (a: string) => avisos.push(a);
    expect(lerConfigAuth({}, aviso)).toBeNull();
    expect(lerConfigAuth(envBase({ AUTH_INTERNAL_URL: 'http://auth.interno:9446' }), aviso)).toBeNull();
    expect(lerConfigAuth(envBase({ AUTH_INTERNAL_URL: 'https://u:p@auth.interno:9446' }), aviso)).toBeNull();
    expect(lerConfigAuth(envBase({ AUTH_INTERNAL_URL: 'https://auth.interno:9446/?x=1' }), aviso)).toBeNull();
    expect(lerConfigAuth(envBase({ COMERCIAL_MTLS_CA: '' }), aviso)).toBeNull();
    // certificado emitido por uma CA que não está no arquivo da CA
    expect(lerConfigAuth(envBase({ COMERCIAL_MTLS_CERT: gravar('intruso.crt', m.intruso.cert), COMERCIAL_MTLS_KEY: gravar('intruso.key', m.intruso.key) }), aviso)).toBeNull();
    expect(lerConfigAuth(envBase({ COMERCIAL_MTLS_KEY: gravar('outra.key', m.srv.key) }), aviso)).toBeNull();
    expect(avisos.length).toBe(7);
    for (const a of avisos) {
      expect(a).toMatch(/^login do painel desligado/);
      expect(a).not.toContain('PRIVATE KEY');
    }
  });
});

describe('transporte mTLS de verdade (ML-DSA-65, só X25519MLKEM768), identidade institucional-api', () => {
  const servicos = () => {
    const cfg = lerConfigAuth(envBase(), () => {})!;
    return criarServicosAuth(chamadorMtls(cfg));
  };

  test('login, autorização, renovação, logout e troca de senha seguem o contrato e chegam com o certificado institucional-api', async () => {
    falso = criarAuthFalso();
    falso.conta(EMAIL, { senha: SENHA, acesso: true });
    vistos.length = 0;
    const s = servicos();
    const r = await s.senha(EMAIL, SENHA, IP);
    expect(r.status).toBe('authenticated');
    expect(r.email).toBe(EMAIL);
    expect(valido('LoginResponse', r)).toBe(true);
    // o pedido que o servidor viu cumpre o schema do contrato, com o app e o IP certos
    const pedido = falso.f.chamadas[0];
    expect(pedido.caminho).toBe('/v1/login/password');
    expect(valido('LoginPasswordRequest', pedido.corpo)).toBe(true);
    expect(pedido.corpo).toMatchObject({ app_code: 'institucional', email: EMAIL, password: SENHA, client_ip: IP });
    expect(vistos[0].san).toBe('URI:urn:aevias:service:institucional-api');

    const a = await s.autorizar(r.access_key);
    expect(a.subject.auth_user_id).toBe(r.auth_user_id);
    const nova = await s.renovar(r.refresh_key);
    expect(nova.access_key).not.toBe(r.access_key);
    await s.sair({ access_key: nova.access_key, refresh_key: nova.refresh_key });
    await expect(s.autorizar(nova.access_key)).rejects.toMatchObject({ status: 401, code: 'session_revoked' });
    expect(falso.f.chamadas.map((c) => c.caminho)).toEqual(['/v1/login/password', '/v1/authorize', '/v1/login/refresh', '/v1/login/logout', '/v1/authorize']);

    const l2 = await s.senha(EMAIL, SENHA, IP);
    await s.trocarSenha(l2.access_key, SENHA, 'Outra-Senha-Ficticia-Nova-9931');
    const troca = falso.f.chamadas.at(-1)!;
    expect(troca.caminho).toBe('/v1/account/password');
    expect(valido('AccountPasswordRequest', troca.corpo)).toBe(true);
    expect(troca.corpo).toMatchObject({ access_key: l2.access_key, current_password: SENHA });
    expect(troca.corpo.password_ticket).toBeUndefined();
  });

  test('recusas do sistema central viram ErroAuth com o código do contrato; a senha não aparece em nada do erro', async () => {
    falso = criarAuthFalso();
    falso.conta(EMAIL, { senha: SENHA, acesso: true });
    falso.conta('sem.acesso@afirmaevias.com.br', { senha: SENHA, acesso: false });
    const s = servicos();
    const errar = async (email: string, senha: string) => {
      try {
        await s.senha(email, senha, IP);
      } catch (e) {
        return e as ErroAuth;
      }
      throw new Error('devia recusar');
    };
    const errado = await errar(EMAIL, SENHA + 'x');
    expect(errado).toBeInstanceOf(ErroAuth);
    expect([errado.status, errado.code]).toEqual([401, 'invalid_credentials']);
    const semAcesso = await errar('sem.acesso@afirmaevias.com.br', SENHA);
    expect([semAcesso.status, semAcesso.code]).toEqual([403, 'app_not_allowed']);
    const inexistente = await errar('ninguem@afirmaevias.com.br', SENHA);
    expect([inexistente.status, inexistente.code]).toEqual([401, 'invalid_credentials']);
    for (const e of [errado, semAcesso, inexistente]) {
      expect(e.message).toBe('Operação não permitida.');
      expect(e.indisponivel).toBe(false);
      expect(JSON.stringify(e) + e.message + String(e.stack)).not.toContain(SENHA);
    }
    // 429 do limite de tentativas
    falso.f.limite = true;
    expect((await errar(EMAIL, SENHA)).status).toBe(429);
  });

  test('sistema central fora do ar, 5xx, corpo estranho e dois fatores = 503, nunca login', async () => {
    falso = criarAuthFalso();
    falso.conta(EMAIL, { senha: SENHA, acesso: true });
    const s = servicos();
    const cod = async (p: Promise<unknown>) => {
      try {
        await p;
      } catch (e) {
        const x = mapearFalha(e);
        return [x.status, x.code, x.indisponivel];
      }
      return 'sem erro';
    };
    falso.f.erro5xx = true;
    expect(await cod(s.senha(EMAIL, SENHA, IP))).toEqual([503, 'core_unavailable', true]);
    falso.f.erro5xx = false;
    falso.f.mfa = true;
    expect(await cod(s.senha(EMAIL, SENHA, IP))).toEqual([503, 'dependency_contract_mismatch', true]);
    // porta fechada: o transporte devolve status null
    const parado = chamadorMtls({ url: new URL('https://127.0.0.1:1/'), ca: Buffer.from(m.ca.cert), cert: Buffer.from(m.site.cert), key: Buffer.from(m.site.key) });
    expect(await cod(criarServicosAuth(parado).autorizar('a'.repeat(32)))).toEqual([503, 'core_unavailable', true]);
    // sem certificado de cliente (ou de outra CA): o handshake falha e é 503
    const intruso = chamadorMtls({ url: new URL(url), ca: Buffer.from(m.ca.cert), cert: Buffer.from(m.intruso.cert), key: Buffer.from(m.intruso.key) });
    expect(await cod(criarServicosAuth(intruso).autorizar('a'.repeat(32)))).toEqual([503, 'core_unavailable', true]);
  });

  test('resposta fora do schema do contrato (ou erro sem o corpo Error) é 503 de contrato incompatível', async () => {
    const respostas: RespostaChamada[] = [
      { status: 200, corpo: { status: 'authenticated', email: EMAIL } }, // faltam campos
      { status: 200, corpo: { allowed: false } },
      { status: 401, corpo: { erro: 'sem o schema' } },
      { status: 200, corpo: 'texto' }
    ];
    const s = criarServicosAuth(async () => respostas.shift()!);
    await expect(s.senha(EMAIL, SENHA, IP)).rejects.toMatchObject({ status: 503, code: 'dependency_contract_mismatch' });
    await expect(s.autorizar('a'.repeat(32))).rejects.toMatchObject({ status: 503, code: 'dependency_contract_mismatch' });
    await expect(s.autorizar('a'.repeat(32))).rejects.toMatchObject({ status: 503, code: 'dependency_contract_mismatch' });
    await expect(s.renovar('r'.repeat(32))).rejects.toMatchObject({ status: 503 });
  });

  test('o autorizar confere o request_id e o app da resposta; pedido fora do contrato nem sai', async () => {
    const chamadas: unknown[] = [];
    const s = criarServicosAuth(async (_c, corpo) => {
      chamadas.push(corpo);
      return { status: 200, corpo: { allowed: true, subject: { auth_user_id: '11111111-2222-4333-8444-555555555555', session_id: 's', auth_time: new Date().toISOString(), amr: ['pwd'] }, app_code: 'institucional', request_id: '99999999-2222-4333-8444-555555555555', access_version: 1 } };
    });
    await expect(s.autorizar('a'.repeat(32))).rejects.toMatchObject({ status: 503, code: 'dependency_contract_mismatch' });
    chamadas.length = 0;
    // senha vazia e grande demais, e-mail fora do formato: recusados pelo schema antes de qualquer chamada
    await expect(s.senha(EMAIL, '', IP)).rejects.toMatchObject({ status: 400 });
    await expect(s.senha(EMAIL, 'x'.repeat(1025), IP)).rejects.toMatchObject({ status: 400 });
    await expect(s.senha('com espaço@x', SENHA, IP)).rejects.toMatchObject({ status: 400 });
    await expect(s.trocarSenha('a'.repeat(32), SENHA, 'curta')).rejects.toMatchObject({ status: 400 });
    expect(chamadas).toEqual([]);
  });
});

describe('IP do cliente no formato do contrato', () => {
  test('ipv4, ipv6 e ipv4 mapeado passam; zona é cortada; lixo vira 0.0.0.0', () => {
    for (const ip of ['127.0.0.1', '::1', '::ffff:127.0.0.1', '2804:1b3:abcd::1']) {
      expect(ipParaAuth(ip)).toBe(ip);
      expect(valido('LoginPasswordRequest', { app_code: 'institucional', request_id: '11111111-2222-4333-8444-555555555555', email: EMAIL, password: 'x', client_ip: ipParaAuth(ip) })).toBe(true);
    }
    expect(ipParaAuth('fe80::1%eth0')).toBe('fe80::1');
    expect(ipParaAuth('nao-e-ip')).toBe('0.0.0.0');
    expect(ipParaAuth(undefined)).toBe('0.0.0.0');
  });
});

describe('sessão do painel: chave derivada, cifra e identificador', () => {
  const estado: EstadoSessao = {
    auth_user_id: '11111111-2222-4333-8444-555555555555',
    email: EMAIL,
    auth_time: new Date().toISOString(),
    access_key: 'acesso-' + 'a'.repeat(40),
    access_expires_at: new Date().toISOString(),
    refresh_key: 'renova-' + 'r'.repeat(40),
    session_expires_at: new Date().toISOString()
  };

  test('a chave é derivada por HKDF-SHA256 do SESSION_SECRET (32 bytes, determinística, finalidade própria)', () => {
    const k = subchaveSessao('segredo-de-sessao');
    expect(k).toHaveLength(32);
    expect(subchaveSessao('segredo-de-sessao').equals(k)).toBe(true);
    expect(subchaveSessao('outro-segredo').equals(k)).toBe(false);
    expect(k.equals(Buffer.from('segredo-de-sessao'))).toBe(false);
  });

  test('cifra AES-256-GCM: não vaza as chaves no texto, volta igual, e adulteração ou outra chave não decifra', () => {
    const k = subchaveSessao('s1');
    const texto = cifrar(k, estado);
    expect(texto).not.toContain(estado.access_key);
    expect(texto).not.toContain(estado.refresh_key);
    expect(decifrar(k, texto)).toEqual(estado);
    expect(cifrar(k, estado)).not.toBe(texto); // IV novo a cada vez
    expect(decifrar(subchaveSessao('s2'), texto)).toBeNull();
    const [iv, tag, corpo] = texto.split('.');
    const adulterado = [iv, tag, Buffer.from(Buffer.from(corpo, 'base64url').map((b, i) => (i === 3 ? b ^ 1 : b))).toString('base64url')].join('.');
    expect(decifrar(k, adulterado)).toBeNull();
    expect(decifrar(k, [iv, tag.slice(0, 8), corpo].join('.'))).toBeNull(); // etiqueta curta
    expect(decifrar(k, 'lixo')).toBeNull();
    expect(decifrar(k, '')).toBeNull();
  });

  test('o identificador do cookie tem 256 bits aleatórios (43 caracteres base64url); no banco vai só o SHA-256', () => {
    const ids = new Set(Array.from({ length: 50 }, () => novoIdSessao()));
    expect(ids.size).toBe(50);
    for (const id of ids) {
      expect(id).toMatch(ID_SESSAO);
      expect(Buffer.from(id, 'base64url')).toHaveLength(32);
      expect(sha256(id)).toMatch(/^[0-9a-f]{64}$/);
      expect(sha256(id)).not.toContain(id);
    }
    expect(ID_SESSAO.test('curto')).toBe(false);
    expect(SESSAO_MAX_S).toBe(24 * 3600);
  });
});

describe('não existe mais caminho que compare senha local', () => {
  const raiz = path.join(process.cwd(), 'src');
  const arquivos = (d: string): string[] => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? arquivos(path.join(d, e.name)) : [path.join(d, e.name)]));
  const producao = arquivos(raiz).filter((f) => /\.(ts|ejs)$/.test(f) && !/\.test\.ts$/.test(f) && !f.endsWith('auth-falso-teste.ts') && !f.endsWith('pki-teste.ts'));

  test('nenhum arquivo de produção usa bcrypt, lê senha_hash ou define gerarHashSenha', () => {
    expect(producao.length).toBeGreaterThan(30);
    for (const f of producao) {
      const texto = fs.readFileSync(f, 'utf8');
      expect(texto, f).not.toMatch(/bcrypt|gerarHashSenha|HASH_DE_ESPERA|ADMIN_PASSWORD/i);
      expect(texto, f).not.toMatch(/\bsenha_hash\b/);
    }
    const pacote = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'package.json'), 'utf8'));
    expect(JSON.stringify(pacote)).not.toMatch(/bcrypt/i);
    expect(fs.readFileSync(path.join(process.cwd(), 'package-lock.json'), 'utf8')).not.toMatch(/bcryptjs/);
  });

  test('o servidor falso é só de teste: nenhum arquivo de produção o importa', () => {
    for (const f of producao) expect(fs.readFileSync(f, 'utf8'), f).not.toMatch(/auth-falso-teste|pki-teste/);
  });

  test('a única senha que o painel envia sai pelo cliente do sistema central (auth-cliente.ts), nunca para banco ou log', () => {
    const admin = fs.readFileSync(path.join(raiz, 'routes', 'admin.ts'), 'utf8');
    const auth = fs.readFileSync(path.join(raiz, 'auth.ts'), 'utf8');
    expect(admin).not.toMatch(/INSERT INTO admin_usuarios \([^)]*senha/);
    expect(admin).not.toMatch(/log\.[a-z]+\([^)]*senha/i);
    expect(auth).not.toMatch(/INSERT INTO admin_usuarios \([^)]*senha/);
  });

  test('nenhum texto das telas do painel cita o sistema central; a tela de usuários não pede mais senha provisória', () => {
    const telas = ['login', 'usuarios', 'dashboard', 'topo', 'rodape'].map((n) => fs.readFileSync(path.join(raiz, 'views', 'admin', `${n}.ejs`), 'utf8'));
    for (const t of telas) expect(t).not.toMatch(/\bAUTH\b|aevias-auth|mTLS/);
    const usuarios = telas[1];
    expect(usuarios).not.toMatch(/name="senha"/);
    expect(usuarios).not.toMatch(/Senha provisória/);
    expect(usuarios).toMatch(/liberado pelo RH/);
    const admin = fs.readFileSync(path.join(raiz, 'routes', 'admin.ts'), 'utf8');
    const mensagens = [...admin.matchAll(/const (ERRO_[A-Z]+|AVISO_[A-Z_]+) = '([^']*)'/g)].map((x) => x[2]);
    expect(mensagens.length).toBe(4);
    for (const t of mensagens) expect(t).not.toMatch(/\bAUTH\b/);
  });
});
