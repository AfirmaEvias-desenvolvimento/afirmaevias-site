// Só para os testes (sem o executável openssl: o CI usa Ubuntu com OpenSSL 3.0, que não conhece ML-DSA).
// 1) PKI NOVA: o gerador do bundle do AUTH (server/local/certificates.mjs, C24), vendorizado byte a byte em
//    contracts/vendor/auth-local/: CA e folhas ML-DSA-65 (NIST FIPS 204, RFC 9881) emitidas só com o Node.
// 2) PKI CLÁSSICA: RSA-2048 + sha256WithRSAEncryption, como a CA do AUTH antes do C24, emitida aqui mesmo com o Node, para provar
//    a troca de CA (F1/F2: arquivo da CA com a RSA antiga + a ML-DSA-65 nova) com folhas RSA de verdade.
// Mesmo formato nos dois ({ key, cert } em PEM) e as mesmas SANs: cliente `urn:aevias:service:<id>`, servidor localhost/127.0.0.1.
import { X509Certificate, createHash, createPrivateKey, createPublicKey, generateKeyPairSync, randomBytes, sign, type KeyObject } from 'node:crypto';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export type Material = { key: string; cert: string };

export type GeradorPki = {
  KEY_ALGORITHM: string;
  localCertificateAuthority(o?: { days?: number; commonName?: string }): Material;
  issueCertificate(ca: Material, o: { serviceId: string; server?: boolean; days?: number; dnsNames?: string[] }): Material;
  splitPemCertificates(texto: string): string[];
};

const arquivoGerador = new URL('../contracts/vendor/auth-local/certificates.mjs', import.meta.url);
/** Enquanto o bundle C24 não é vendorizado, os testes ML-DSA são pulados (relatório parcial "aguardando o bundle C24"). */
export const gerador: GeradorPki | null = existsSync(fileURLToPath(arquivoGerador)) ? await import(arquivoGerador.href) : null;

const tamanho = (n: number) => {
  if (n < 0x80) return Buffer.from([n]);
  const b: number[] = [];
  while (n > 0) {
    b.unshift(n & 0xff);
    n = Math.floor(n / 256);
  }
  return Buffer.from([0x80 | b.length, ...b]);
};
const tlv = (tag: number, conteudo: Buffer) => Buffer.concat([Buffer.from([tag]), tamanho(conteudo.length), conteudo]);
const seq = (...itens: Buffer[]) => tlv(0x30, Buffer.concat(itens));
const inteiro = (b: Buffer) => tlv(0x02, b[0] & 0x80 ? Buffer.concat([Buffer.from([0]), b]) : b);
const verdadeiro = () => tlv(0x01, Buffer.from([0xff]));
const octetos = (b: Buffer) => tlv(0x04, b);
const bits = (b: Buffer, sobra = 0) => tlv(0x03, Buffer.concat([Buffer.from([sobra]), b]));
function oid(texto: string) {
  const arcos = texto.split('.').map(Number);
  const saida = [40 * arcos[0] + arcos[1]];
  for (const a of arcos.slice(2)) {
    const b = [a & 0x7f];
    let v = Math.floor(a / 128);
    while (v > 0) {
      b.unshift(0x80 | (v & 0x7f));
      v = Math.floor(v / 128);
    }
    saida.push(...b);
  }
  return tlv(0x06, Buffer.from(saida));
}
const hora = (d: Date) => tlv(0x17, Buffer.from(`${d.toISOString().replace(/[-:T]/g, '').slice(2, 14)}Z`)); // UTCTime (até 2049)
const nome = (cn: string) => seq(tlv(0x31, seq(oid('2.5.4.3'), tlv(0x0c, Buffer.from(cn, 'utf8')))));
const extensao = (id: string, critica: boolean, valor: Buffer) => seq(oid(id), ...(critica ? [verdadeiro()] : []), octetos(valor));
const SHA256_RSA = seq(oid('1.2.840.113549.1.1.11'), Buffer.from([0x05, 0x00]));
// identificador da chave (não é segurança): o authorityKeyIdentifier da folha repete o subjectKeyIdentifier da CA
const idChave = (k: KeyObject) => createHash('sha1').update(createPublicKey(k).export({ type: 'spki', format: 'der' })).digest();
const pem = (der: Buffer) => `-----BEGIN CERTIFICATE-----\n${der.toString('base64').match(/.{1,64}/g)!.join('\n')}\n-----END CERTIFICATE-----\n`;
const novaChave = () => generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey;

function emitir(emissor: { chave: KeyObject; cn: string }, cn: string, chave: KeyObject, extensoes: Buffer[], dias: number) {
  const agora = Math.floor(Date.now() / 1000) * 1000;
  const serie = randomBytes(16);
  serie[0] = serie[0] & 0x7f || 1;
  const tbs = seq(
    tlv(0xa0, inteiro(Buffer.from([2]))),
    inteiro(serie),
    SHA256_RSA,
    nome(emissor.cn),
    seq(hora(new Date(agora - 300_000)), hora(new Date(agora + dias * 86_400_000))),
    nome(cn),
    createPublicKey(chave).export({ type: 'spki', format: 'der' }),
    tlv(0xa3, seq(...extensoes, extensao('2.5.29.14', false, octetos(idChave(chave))), extensao('2.5.29.35', false, seq(tlv(0x80, idChave(emissor.chave))))))
  );
  return pem(seq(tbs, SHA256_RSA, bits(sign('sha256', tbs, emissor.chave))));
}

/** CA RSA autoassinada (basicConstraints CA, keyUsage keyCertSign + cRLSign). */
export function caClassica(cn = 'CA RSA de teste', dias = 2): Material {
  const chave = novaChave();
  const cert = emitir({ chave, cn }, cn, chave, [
    extensao('2.5.29.19', true, seq(verdadeiro(), inteiro(Buffer.from([0])))),
    extensao('2.5.29.15', true, bits(Buffer.from([0x06]), 1))
  ], dias);
  return { key: chave.export({ type: 'pkcs8', format: 'pem' }) as string, cert };
}

/** Folha RSA emitida pela CA clássica: cliente (`urn:aevias:service:<id>`, clientAuth) ou servidor (localhost/127.0.0.1, serverAuth). */
export function folhaClassica(ca: Material, { serviceId, server = false, dias = 2 }: { serviceId: string; server?: boolean; dias?: number }): Material {
  const emissor = { chave: createPrivateKey(ca.key), cn: /CN=([^\n]+)/.exec(new X509Certificate(ca.cert).subject)![1] };
  const chave = novaChave();
  const nomes = server
    ? [tlv(0x82, Buffer.from('localhost', 'ascii')), tlv(0x87, Buffer.from([127, 0, 0, 1]))]
    : [tlv(0x86, Buffer.from(`urn:aevias:service:${serviceId}`, 'ascii'))];
  const cert = emitir(emissor, server ? 'localhost' : serviceId, chave, [
    extensao('2.5.29.19', true, seq()),
    extensao('2.5.29.15', true, bits(Buffer.from([0xa0]), 5)), // digitalSignature + keyEncipherment (perfil RSA antigo)
    extensao('2.5.29.37', false, seq(oid(server ? '1.3.6.1.5.5.7.3.1' : '1.3.6.1.5.5.7.3.2'))),
    extensao('2.5.29.17', false, seq(...nomes))
  ], dias);
  return { key: chave.export({ type: 'pkcs8', format: 'pem' }) as string, cert };
}
