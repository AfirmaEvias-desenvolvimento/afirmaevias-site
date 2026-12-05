// TLS pós-quântico num ponto só (inventário em docs/CRIPTOGRAFIA-PQC.md). Troca de chaves híbrida ML-KEM-768 + X25519
// (NIST FIPS 203; IETF draft-ietf-tls-ecdhe-mlkem, grupo X25519MLKEM768 = 0x11EC no TLS 1.3, o mesmo dos navegadores).
// A troca de chaves vem primeiro na transição (NIST IR 8547) por causa do "grava agora, decifra depois".
// Exige Node 26 (OpenSSL 3.5): com um OpenSSL que não conhece o grupo, o Node recusa a lista e o TLS não sobe.

/**
 * Grupos de troca de chaves em ordem de preferência: o híbrido primeiro; X25519 e P-256 ficam de RESERVA enquanto os
 * serviços do hipersistema sobem em horas diferentes (um par cujo OpenSSL ainda não tem ML-KEM negocia X25519 sem quebrar).
 * Tirar a reserva só quando todos estiverem no Node 26.
 */
export const GRUPOS_TLS = 'X25519MLKEM768:X25519:P-256';

/**
 * mTLS INTERNO, entre serviços nossos (todos Node): híbrido primeiro e só TLS 1.3. Usado no cliente da conexão 1
 * (site → Comercial), no cliente do AUTH (service-authorize-peer) e no listener do feed do RH.
 */
export const TLS_INTERNO = Object.freeze({ ecdhCurve: GRUPOS_TLS, minVersion: 'TLSv1.3' as const });
