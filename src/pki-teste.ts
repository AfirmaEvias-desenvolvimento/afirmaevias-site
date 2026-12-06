// Só para os testes: o gerador de certificados do bundle do AUTH (server/local/certificates.mjs do C24), vendorizado byte a byte
// em contracts/vendor/auth-local/. Emite CA e folhas só com o Node, sem o executável openssl (o CI usa Ubuntu com OpenSSL 3.0, que
// não conhece ML-DSA): ML-DSA-65 por padrão (NIST FIPS 204, RFC 9881) e `algorithm: 'rsa-2048'` para reproduzir a PKI de antes
// do C24 nos testes da troca de CA (F1/F2: arquivo da CA com a RSA antiga + a ML-DSA-65 nova). Obrigatório: sem ele o teste falha.

export type Material = { key: string; cert: string };
export type Algoritmo = 'ml-dsa-65' | 'ecdsa-p256' | 'ecdsa-p384' | 'rsa-2048';

export type GeradorPki = {
  KEY_ALGORITHM: string;
  KEY_ALGORITHMS: readonly Algoritmo[];
  localCertificateAuthority(o?: { days?: number; commonName?: string; algorithm?: Algoritmo }): Material;
  issueCertificate(ca: Material, o: { serviceId: string; server?: boolean; days?: number; dnsNames?: string[]; ipAddresses?: string[]; algorithm?: Algoritmo }): Material;
  splitPemCertificates(texto: string): string[];
};

export const gerador: GeradorPki = await import(new URL('../contracts/vendor/auth-local/certificates.mjs', import.meta.url).href);
