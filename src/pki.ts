// Conferência dos certificados do mTLS SEM fixar algoritmo (C24, 06/12/2026; inventário em docs/CRIPTOGRAFIA-PQC.md).
// A CA privada do AUTH troca de RSA-2048 para ML-DSA-65 (NIST FIPS 204; certificados conforme a RFC 9881) em fases:
//   F0 tudo RSA; F1 o arquivo da CA traz DUAS CAs (antiga RSA + nova ML-DSA); F2 cada serviço troca a própria folha;
//   F3 só a CA nova. Por isso: a CA pode ter um OU MAIS certificados (a folha confere com QUALQUER um), a chave pode ser
//   RSA, ECDSA ou ML-DSA, e nada aqui olha tipo/tamanho de chave nem cabeçalho "BEGIN RSA".
import { X509Certificate, createPrivateKey } from 'node:crypto';

const PEM_CERTIFICADO = /-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g;

/** Separa um texto PEM com um ou mais certificados (`new X509Certificate(pem)` lê só o PRIMEIRO). */
export function separarPem(texto: string | Buffer): string[] {
  return (String(texto).match(PEM_CERTIFICADO) ?? []).map((p) => `${p}\n`);
}

/** Nomes das variáveis de ambiente, só para as mensagens de erro (nunca o conteúdo). */
export type NomesPar = { ca: string; cert: string; key: string };

/** Todas as CAs do arquivo; recusa arquivo sem certificado PEM ou com certificado que não é de CA. */
export function lerCas(texto: string | Buffer, nome: string): X509Certificate[] {
  const pems = separarPem(texto);
  if (!pems.length) throw new Error(`${nome} sem certificado PEM`);
  return pems.map((p) => {
    let c: X509Certificate;
    try {
      c = new X509Certificate(p);
    } catch {
      throw new Error(`${nome} com certificado ilegível`);
    }
    if (!c.ca) throw new Error(`${nome} contém certificado que não é de CA`);
    return c;
  });
}

/** Certificado (o primeiro do arquivo) na validade e com a chave privada que corresponde a ele. Devolve o certificado. */
export function conferirPar(cert: string | Buffer, key: string | Buffer, nomes: Pick<NomesPar, 'cert' | 'key'>, agora = Date.now()) {
  const [primeiro] = separarPem(cert);
  if (!primeiro) throw new Error(`${nomes.cert} sem certificado PEM`);
  let folha: X509Certificate;
  try {
    folha = new X509Certificate(primeiro);
  } catch {
    throw new Error(`${nomes.cert} ilegível`);
  }
  if (Date.parse(folha.validTo) <= agora || Date.parse(folha.validFrom) > agora) throw new Error(`${nomes.cert} fora da validade`);
  let chave;
  try {
    chave = createPrivateKey(key);
  } catch {
    throw new Error(`${nomes.key} ilegível`);
  }
  if (!folha.checkPrivateKey(chave)) throw new Error(`${nomes.key} não é a chave de ${nomes.cert}`);
  return folha;
}

/**
 * Identidade técnica (certificado de cliente mTLS) conferida ao ler a configuração: par certificado/chave válido e folha
 * emitida por QUALQUER uma das CAs do arquivo da CA (assinatura verificada com a chave pública da CA, seja RSA, ECDSA ou ML-DSA).
 */
export function conferirIdentidade(m: { ca: string | Buffer; cert: string | Buffer; key: string | Buffer }, nomes: NomesPar, agora = Date.now()) {
  const cas = lerCas(m.ca, nomes.ca);
  const folha = conferirPar(m.cert, m.key, nomes, agora);
  if (!cas.some((ca) => folha.checkIssued(ca) && folha.verify(ca.publicKey)))
    throw new Error(`${nomes.cert} não foi emitido por nenhuma CA de ${nomes.ca}`);
  return folha;
}
