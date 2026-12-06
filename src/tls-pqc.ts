// TLS pós-quântico num ponto só (inventário em docs/CRIPTOGRAFIA-PQC.md). Troca de chaves híbrida ML-KEM-768 + X25519
// (NIST FIPS 203; IETF draft-ietf-tls-ecdhe-mlkem, grupo X25519MLKEM768 = 0x11EC no TLS 1.3, o mesmo dos navegadores).
// A troca de chaves vem primeiro na transição (NIST IR 8547) por causa do "grava agora, decifra depois".
// Exige Node 26 (OpenSSL 3.5): com um OpenSSL que não conhece o grupo, o Node recusa a lista e o TLS não sobe.
//
// O site não tem listener público com TLS próprio: na Railway a borda pública termina o TLS (e já negocia X25519MLKEM768
// com reserva clássica para navegador antigo) e fala HTTP com o serviço. Todo TLS que o nosso código monta é mTLS interno.

/**
 * mTLS entre serviços nossos: SÓ o híbrido, sem reserva clássica (C24, 06/12/2026). Todos os serviços do hipersistema estão
 * no Node 26 (OpenSSL 3.5) desde 05/12; um par que só ofereça X25519/P-256 é recusado no handshake.
 */
export const GRUPOS_TLS_INTERNO = 'X25519MLKEM768';

/**
 * mTLS INTERNO, entre serviços nossos (todos Node 26): só o híbrido e só TLS 1.3. Usado no cliente da conexão 1
 * (site → Comercial), no cliente do AUTH (service-authorize-peer) e no listener do feed do RH.
 */
export const TLS_INTERNO = Object.freeze({ ecdhCurve: GRUPOS_TLS_INTERNO, minVersion: 'TLSv1.3' as const });
