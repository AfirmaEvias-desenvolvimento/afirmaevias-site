# Criptografia e transição pós-quântica (CBOM) — Site institucional

Inventário da criptografia que o **nosso código** usa, com o que já resiste a um computador quântico, o que mudou em
05/12/2026 (Node 26 + TLS híbrido) e o que fica para depois. Vale para os serviços `institucional` e `site-migrate`.

## Padrões seguidos

- **NIST FIPS 203** (ML-KEM), **FIPS 204** (ML-DSA), **FIPS 205** (SLH-DSA) e **SP 800-227** (como usar um KEM).
- **NIST IR 8547** (transição): chave pública clássica de 112 bits fica obsoleta em 2030 e proibida em 2035; a **troca de
  chaves vem primeiro** por causa do "grava agora, decifra depois" (quem grava o tráfego hoje pode decifrá-lo no futuro).
- **IETF draft-ietf-tls-ecdhe-mlkem**: grupo híbrido `X25519MLKEM768` (código 0x11EC) no TLS 1.3, o mesmo dos navegadores.
  Híbrido (clássico + ML-KEM) é o recomendado por **ANSSI** e **BSI** durante a transição.
- Simétrico e hash: **AES-256 (GCM)** e **SHA-256 ou maior** já são considerados seguros contra computador quântico
  (o CNSA 2.0 usa AES-256/SHA-384).
- Assinaturas pós-quânticas em TLS (draft-ietf-tls-mldsa), certificados compostos (draft-ietf-lamps-pq-composite-sigs),
  JOSE/COSE (draft-ietf-cose-dilithium) e PDF/PAdES **ainda não têm padrão final de uso**: não migramos assinatura,
  certificado, JWT nem PDF agora (ver "Fica para depois").

## O que mudou em 05/12/2026

1. **Node 26** (LTS ativa, OpenSSL 3.5): `deploy/railway/Dockerfile` (`node:26-bookworm-slim` nos três estágios),
   `engines.node >= 26`, CI (`node-version: '26'`), `@types/node ^26`, README, `RAILWAY-PRONTO.md` e `docs/`.
2. **TLS híbrido pós-quântico num ponto só**: `src/tls-pqc.ts`.
   - `GRUPOS_TLS = 'X25519MLKEM768:X25519:P-256'`: híbrido primeiro; X25519/P-256 ficam de **reserva** enquanto os
     serviços do hipersistema sobem em horas diferentes (um par cujo OpenSSL ainda não tem ML-KEM negocia X25519, sem quebrar).
   - `TLS_INTERNO` (grupos acima + `minVersion: 'TLSv1.3'`): só no mTLS entre serviços nossos (todos Node).
3. Aplicado em:
   - `src/comercial.ts` — `transporteMtls`, o único cliente mTLS do site: conexão 1 (site → listener de serviço do
     Comercial, pedido de orçamento como lead) e as chamadas ao AUTH (`service-authorize-peer`) do feed.
   - `src/integracao-servidor.ts` — listener mTLS do feed do RH (`INTEGRACAO_PORT`, coletor `rh-collector`): antes TLS 1.2
     mínimo e grupos padrão; agora `TLS_INTERNO`.
   - O listener público não tem TLS próprio: a borda da Railway termina o TLS (`PUBLIC_HTTP=1`) e **já negocia
     `X25519MLKEM768`**.
4. Teste: `src/tls-pqc.test.ts` — listener real do feed (opções montadas por `lerConfigIntegracao`) + cliente com o helper
   conferem `getEphemeralKeyInfo().name === 'X25519MLKEM768'` em TLS 1.3; cliente só TLS 1.2 é recusado; par clássico
   (só X25519) ainda entra (reserva); o `transporteMtls` fecha com servidor que só aceita o híbrido e trata servidor só
   TLS 1.2 como destino indisponível (o lead fica pendente na fila, como em qualquer falha de rede).

## Inventário

| Algoritmo | Onde (arquivo) | Para quê | Resiste a quântico? | Ação | Quando |
|---|---|---|---|---|---|
| TLS 1.3 + `X25519MLKEM768` (ML-KEM-768 + X25519) | `src/tls-pqc.ts` → `src/comercial.ts`, `src/integracao-servidor.ts` | Troca de chaves do mTLS interno (site → Comercial, site → AUTH, RH → feed do site) | **Sim** (híbrido, FIPS 203) | Feito; TLS 1.2 recusado no interno | 05/12/2026 |
| TLS da borda Railway | fora do código (`sae-institucional…`, `institucional.afirmaevias.com.br`) | HTTPS público em produção | **Sim** (já negocia `X25519MLKEM768`) | Nada | — |
| Certificados X.509 do mTLS (chave clássica da CA privada do AUTH) | `src/comercial.ts` (`COMERCIAL_MTLS_*`), `src/integracao-servidor.ts` (`INTEGRACAO_*`) | Autenticar cada serviço (SAN `urn:aevias:service:*`) | **Não** (assinatura clássica) | Trocar por ML-DSA ou certificado composto quando o AUTH (dono da CA) adotar o padrão final | Até 2030 |
| HMAC-SHA256 (`@fastify/cookie` assinado com `SESSION_SECRET`) | `src/server.ts`, `src/config.ts` | Cookie de sessão do painel `/admin` | **Sim** (simétrico; segredo de 256 bits) | Nada | — |
| HMAC-SHA256 | `src/integracao-produtor.ts` | Cursor assinado do feed do RH (`INTEGRACAO_CURSOR_KEY`) | **Sim** | Nada | — |
| bcrypt (bcryptjs, custo 12) | `src/auth.ts`, `src/admin-inicial.ts` | Senha das contas do painel | **Sim** (função de senha; quântico só acelera força bruta de forma quadrática) | Nada | — |
| `randomBytes` / `randomUUID` (CSPRNG do OpenSSL) | `src/auth.ts` (token de sessão de 32 bytes), `src/config.ts`, feed | Tokens, segredos, IDs | **Sim** | Nada | — |
| SHA-256 | `src/utils.ts` (IP pseudonimizado), `src/integracao-produtor.ts` (hash de pedido/snapshot), `src/integracao-servidor.ts` (impressão digital do certificado do par), `src/integracao-contrato.ts` (integridade do pacote do AUTH), `src/wallpaper.ts` (comparação de token) | Integridade, pseudonimização e identificadores | **Sim** | Nada | — |
| SHA-1 | `src/assets.ts` | Só a "versão" do arquivo estático na URL (quebra de cache); não é segurança | Não se aplica | Nada (anotado) | — |
| TLS do Postgres (`pg`, `ssl: { rejectUnauthorized: false }` em produção) | `src/db.ts` | Conexão com o banco (template `postgres-ssl` da Railway, rede privada) | Depende do servidor do template | **Não mexer** (fora do nosso controle) | — |
| TLS padrão do Node 26 (cliente) | `src/email.ts` (Resend), `src/carreiras.ts` (vagas do RH pela URL pública) | Serviços de terceiros e URL pública | **Sim** quando o servidor aceita (Node 26 já oferece `X25519MLKEM768` primeiro; Resend e a borda da Railway aceitam) | Nada: fica no padrão do Node | — |

## Fica para depois (e por quê)

- **Assinaturas e certificados** (mTLS, tokens do AUTH): os padrões de uso de ML-DSA em TLS, certificados compostos e
  JOSE/COSE ainda são rascunhos. A CA e os certificados de serviço são do AUTH; quando os padrões fecharem (meta: antes de
  2030, conforme o IR 8547), o AUTH emite os novos certificados e aqui só troca o arquivo.
- **Tirar o clássico do TLS interno** (`GRUPOS_TLS` só com `X25519MLKEM768`): quando **todos** os serviços do hipersistema
  estiverem no Node 26 há algum tempo. Basta editar `src/tls-pqc.ts`.
- **TLS do Postgres**: depende do template da Railway.

## Como voltar atrás

- Imagem: trocar `node:26-bookworm-slim` por `node:22-bookworm-slim` no `deploy/railway/Dockerfile` **e** tirar
  `X25519MLKEM768` de `GRUPOS_TLS` (se o OpenSSL da imagem antiga não conhecer o grupo, o Node recusa a lista e o TLS
  não sobe).
- Só o TLS: em `src/tls-pqc.ts`, `minVersion` volta a `'TLSv1.2'` e/ou `GRUPOS_TLS` volta a `'X25519:P-256'`.
