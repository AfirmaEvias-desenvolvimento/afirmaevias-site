# Criptografia e transição pós-quântica (CBOM) — Site institucional

Inventário da criptografia que o **nosso código** usa, com o que já resiste a um computador quântico, o que mudou em
05/12/2026 (Node 26 + TLS híbrido) e em 06/12/2026 (C24: certificados ML-DSA-65 e mTLS interno só híbrido) e o que continua
clássico (e por quê). Vale para os serviços `institucional` e `site-migrate`.

## Padrões seguidos

- **NIST FIPS 203** (ML-KEM), **FIPS 204** (ML-DSA), **FIPS 205** (SLH-DSA) e **SP 800-227** (como usar um KEM).
- **NIST IR 8547** (transição): chave pública clássica de 112 bits fica obsoleta em 2030 e proibida em 2035; a **troca de
  chaves vem primeiro** por causa do "grava agora, decifra depois" (quem grava o tráfego hoje pode decifrá-lo no futuro).
- **IETF draft-ietf-tls-ecdhe-mlkem**: grupo híbrido `X25519MLKEM768` (código 0x11EC) no TLS 1.3, o mesmo dos navegadores.
  Híbrido (clássico + ML-KEM) é o recomendado por **ANSSI** e **BSI** durante a transição.
- **Assinaturas (padrões fechados; o inventário de 05/12 dizia "rascunho", o que deixou de ser verdade):**
  - **RFC 9881** (out/2025, Proposed Standard): ML-DSA em certificados X.509 (ML-DSA-65 = OID 2.16.840.1.101.3.4.3.18,
    sem parâmetros, contexto vazio; keyUsage sem keyEncipherment).
  - **RFC 9964** (maio/2026, Proposed Standard): ML-DSA em JOSE/COSE (JWK `kty: "AKP"`, `alg: "ML-DSA-65"`).
  - **draft-ietf-tls-mldsa** (ML-DSA no TLS 1.3) aprovado pelo IESG em 10/09/2026 como RFC informativa; código de assinatura
    TLS registrado na IANA (`mldsa65` = 0x0905). TLS 1.3 revisado = **RFC 9846** (jul/2026).
  - Certificado **composto** (draft-ietf-lamps-pq-composite-sigs) ainda está na fila do RFC Editor e o OpenSSL 3.5 não o usa
    no TLS: usamos ML-DSA "puro" (FIPS 204). A troca de chaves continua híbrida (`X25519MLKEM768`).
- Simétrico e hash: **AES-256 (GCM)** e **SHA-256 ou maior** já são considerados seguros contra computador quântico
  (o CNSA 2.0 usa AES-256/SHA-384).

## O que mudou em 06/12/2026 (contrato C24)

1. **mTLS entre serviços nossos só híbrido** (`src/tls-pqc.ts`): `GRUPOS_TLS_INTERNO = 'X25519MLKEM768'` e
   `TLS_INTERNO = { ecdhCurve: GRUPOS_TLS_INTERNO, minVersion: 'TLSv1.3' }`, **sem reserva clássica** (X25519/P-256 saíram).
   Todos os serviços do hipersistema estão no Node 26 (OpenSSL 3.5) desde 05/12. Um par que só ofereça X25519 ou P-256, ou só
   TLS 1.2, é recusado no handshake. Onde vale:
   - `src/comercial.ts` — `transporteMtls`, o único cliente mTLS do site: conexão 1 (site → listener de serviço do Comercial,
     `comercial.railway.internal:9555`) e as chamadas ao AUTH (`service-authorize-peer`) do feed.
   - `src/integracao-servidor.ts` — listener mTLS do feed do RH (`INTEGRACAO_PORT`; só o coletor `rh-collector`, Node 26).
   - **Não há TLS público no nosso código**: o site não tem listener HTTPS próprio. Na Railway a borda pública termina o TLS
     (`PUBLIC_HTTP=1`) e fala HTTP com o serviço; é ela que mantém a reserva clássica para navegador antigo.
2. **PKI do mTLS em ML-DSA-65** (a CA privada é do AUTH; aqui só se lê e confere): `src/pki.ts`.
   - `COMERCIAL_MTLS_CA` e `INTEGRACAO_MTLS_CA` podem ter **um ou mais** certificados (`separarPem`; `new X509Certificate` lê
     só o primeiro): na troca trazem a CA RSA antiga **e** a ML-DSA nova. O `ca` vai inteiro ao TLS (o Node aceita várias
     CAs no mesmo PEM).
   - `lerConfigComercial`: folha `COMERCIAL_MTLS_CERT` na validade, `COMERCIAL_MTLS_KEY` é a chave dela e a folha foi emitida
     por **qualquer** CA de `COMERCIAL_MTLS_CA`. `lerConfigIntegracao`: o mesmo para a identidade de cliente
     (`INTEGRACAO_CLIENT_*` ou `COMERCIAL_MTLS_*`) contra `INTEGRACAO_MTLS_CA`, e validade + chave do par de servidor
     `INTEGRACAO_TLS_*`. Mal configurado continua como antes: **a integração desliga com um aviso no log** e o site segue no ar
     (o lead fica na fila).
   - **Nada fixa o algoritmo**: RSA, ECDSA e ML-DSA passam pelo mesmo caminho. Não há pino de impressão digital local: o site
     manda o SHA-256 do certificado do coletor ao AUTH, que aceita a lista de impressões antigas e novas.
   - Os nomes das variáveis não mudam (na Railway viram referências a variáveis compartilhadas); o embrulho `*_CONTEUDO` →
     `/tmp/arq` grava os dois PEM no mesmo arquivo sem mudança.
3. **Tokens do login (RFC 9964)**: o site não verifica JWT do AUTH (o painel `/admin` tem login próprio; o feed usa mTLS). A
   troca do JWKS do AUTH para ML-DSA-65 não muda nada aqui.
4. Teste: `src/tls-pqc.test.ts`, **sem o executável openssl** (o CI usa Ubuntu com OpenSSL 3.0, que não conhece ML-DSA): as duas
   PKIs (ML-DSA-65 nova e RSA-2048 antiga, mais uma ECDSA) vêm do gerador do bundle C24 do AUTH, vendorizado byte a byte em
   `contracts/vendor/auth-local/certificates.mjs` (carregado por `src/pki-teste.ts`; obrigatório). (i) mTLS ML-DSA-65 ponta a ponta com `getEphemeralKeyInfo().name === 'X25519MLKEM768'` no listener do
   feed e no `transporteMtls`; (ii) cliente só X25519/P-256 recusado e servidor só clássico vira `{ status: null }` (lead na
   fila); (iii) TLS 1.2 recusado nos dois sentidos; (iv) CA com dois PEM (RSA + ML-DSA) aceita folha de qualquer uma na leitura
   da configuração e no handshake, e desliga com aviso folha de outra CA ou chave trocada.

## Como a troca roda em produção (o código aguenta todas as fases)

- **F0**: código C24 publicado com a PKI RSA-2048 atual: nada muda para quem ainda é RSA.
- **F1**: `COMERCIAL_MTLS_CA` e `INTEGRACAO_MTLS_CA` com dois PEM (RSA antiga + ML-DSA nova).
- **F2**: `COMERCIAL_MTLS_CERT/KEY` e `INTEGRACAO_TLS_CERT/KEY` trocados para ML-DSA-65.
- **F3**: só a CA nova. **Ordem**: a CA antiga só sai depois que as folhas do site já são ML-DSA; senão a conexão 1 e o feed
  **desligam com aviso** ("... não foi emitido por nenhuma CA de ...") até a folha ser trocada (o site continua no ar e os leads
  ficam na fila).

## O que mudou em 05/12/2026

1. **Node 26** (LTS ativa, OpenSSL 3.5): `deploy/railway/Dockerfile` (`node:26-bookworm-slim` nos três estágios),
   `engines.node >= 26`, CI (`node-version: '26'`), `@types/node ^26`, README, `RAILWAY-PRONTO.md` e `docs/`.
2. **TLS híbrido pós-quântico num ponto só**: `src/tls-pqc.ts` (híbrido primeiro, com X25519/P-256 de reserva até o C24;
   TLS 1.3 no interno; antes o listener do feed aceitava TLS 1.2 e grupos padrão).

## Inventário

| Algoritmo | Onde (arquivo) | Para quê | Resiste a quântico? | Ação | Quando |
|---|---|---|---|---|---|
| TLS 1.3 só com `X25519MLKEM768` (ML-KEM-768 + X25519) | `src/tls-pqc.ts` → `src/comercial.ts`, `src/integracao-servidor.ts` | Troca de chaves do mTLS interno (site → Comercial, site → AUTH, RH → feed do site) | **Sim** (híbrido, FIPS 203) | Feito; sem reserva clássica e sem TLS 1.2 | 06/12/2026 |
| Certificados X.509 ML-DSA-65 (CA privada do AUTH; RFC 9881) e assinatura TLS `mldsa65` | `src/pki.ts`, `src/comercial.ts` (`COMERCIAL_MTLS_*`), `src/integracao-servidor.ts` (`INTEGRACAO_*`) | Autenticar cada serviço (SAN `urn:aevias:service:*`) | **Sim** (FIPS 204) | Código pronto para RSA → ML-DSA (CA dupla na troca); a troca dos arquivos é do coordenador (F1–F3) | 06/12/2026 |
| TLS da borda Railway | fora do código (`sae-institucional…`, `afirmaevias.com.br` e `www.afirmaevias.com.br`; o `institucional.afirmaevias.com.br` foi retirado em 07/12/2026) | HTTPS público em produção | **Sim** com navegador atual (já negocia `X25519MLKEM768`); a borda mantém reserva clássica e certificado público clássico para navegador | Nada (fora do nosso controle) | — |
| HMAC-SHA256 (`@fastify/cookie` assinado com `SESSION_SECRET`) | `src/server.ts`, `src/config.ts` | Cookie de sessão do painel `/admin` | **Sim** (simétrico; segredo de 256 bits) | Nada | — |
| HMAC-SHA256 | `src/integracao-produtor.ts` | Cursor assinado do feed do RH (`INTEGRACAO_CURSOR_KEY`) | **Sim** | Nada | — |
| AES-256-GCM, chave por HKDF-SHA256 do `SESSION_SECRET` | `src/auth-sessao.ts` | Chaves de acesso/renovação do AUTH guardadas na sessão do painel (a senha não é guardada: vai só ao AUTH por mTLS) | **Sim** (simétrico de 256 bits) | Nada | — |
| `randomBytes` / `randomUUID` (CSPRNG do OpenSSL) | `src/auth-sessao.ts` (identificador de sessão de 32 bytes), `src/config.ts`, feed | Tokens, segredos, IDs | **Sim** | Nada | — |
| SHA-256 | `src/utils.ts` (IP pseudonimizado), `src/integracao-produtor.ts` (hash de pedido/snapshot), `src/integracao-servidor.ts` (impressão digital do certificado do par), `src/integracao-contrato.ts` (integridade do pacote do AUTH), `src/wallpaper.ts` (comparação de token) | Integridade, pseudonimização e identificadores | **Sim** | Nada | — |
| SHA-1 | `src/assets.ts` | Só a "versão" do arquivo estático na URL (quebra de cache); não é segurança | Não se aplica | Nada (anotado) | — |
| TLS do Postgres (`pg`, `ssl: { rejectUnauthorized: false }` em produção) | `src/db.ts` | Conexão com o banco (template `postgres-ssl` da Railway, rede privada) | Depende do servidor do template | **Não mexer** (fora do nosso controle) | — |
| WireGuard da rede privada da Railway (`*.railway.internal`) | fora do código | Túnel entre os serviços (por baixo do nosso mTLS) | Não (Curve25519; a proteção pós-quântica do tráfego interno é o nosso mTLS híbrido por cima) | Nada (fora do nosso controle) | — |
| TLS padrão do Node 26 (cliente) | `src/email.ts` (Resend), `src/carreiras.ts` (vagas do RH pela URL pública, atrás da borda) | Serviços de terceiros e URL pública | **Sim** quando o servidor aceita (Node 26 já oferece `X25519MLKEM768` primeiro; Resend e a borda da Railway aceitam) | Nada: fica no padrão do Node (com reserva, porque não é mTLS nosso) | — |

## O que continua clássico (e por quê)

- **Borda pública da Railway e navegadores**: a borda já negocia `X25519MLKEM768`, mas mantém X25519/P-256 e certificado
  público clássico para navegador antigo; não é nosso código.
- **Postgres da Railway**: TLS do template `postgres-ssl`, fora do nosso controle.
- **WireGuard da rede privada da Railway**: túnel da plataforma; por cima dele o nosso mTLS já é híbrido e ML-DSA.
- **Serviços de terceiros e URLs públicas** (Resend, vagas do RH pela borda): padrão do Node 26, que oferece o híbrido primeiro.

## Como voltar atrás

- **Só a reserva clássica do mTLS interno**: em `src/tls-pqc.ts`, `GRUPOS_TLS_INTERNO` volta a `'X25519MLKEM768:X25519:P-256'`.
  Um deploy, sem mexer em variável.
- **Certificados**: voltar a CA dupla (ou só a RSA) e às folhas RSA nas variáveis. O código aceita os dois algoritmos, então
  não precisa de deploy de código; só a ordem de F3 ao contrário: primeiro a CA, depois a folha.
- Imagem: trocar `node:26-bookworm-slim` por `node:22-bookworm-slim` no `deploy/railway/Dockerfile` **e** tirar
  `X25519MLKEM768` dos grupos (se o OpenSSL da imagem antiga não conhecer o grupo, o Node recusa a lista e o TLS não sobe);
  certificados ML-DSA também exigem OpenSSL 3.5.
- Só a versão mínima: em `src/tls-pqc.ts`, `minVersion` volta a `'TLSv1.2'`.
