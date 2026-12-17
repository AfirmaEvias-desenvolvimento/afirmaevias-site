# RAILWAY-PRONTO — afirmaevias-site (Site institucional)

Fase 0 (preparação do código para a Railway), feita em 19/11/2026. Nenhum deploy foi feito. O Site não estava no plano
original do guia do Chrome e entra agora com os serviços `site` e `site-migrate` e o Postgres `pg-site`.

- **Repositório:** `AfirmaEvias-desenvolvimento/afirmaevias-site`, branch `main`.
- **Commit da Fase 0:** `2058ae78cf149835cac026cf83d7df602744658a` (o código; este arquivo foi atualizado no commit seguinte só para registrar o hash).
- **Imagem:** não construída localmente (Docker não roda nesta máquina, falta o WSL). Build (`npm ci` + `npm run build`),
  dependências de produção, layout da imagem, migração com `--runtime` e subida com `site_app` + `PUBLIC_HTTP=1` +
  `HOST=::` foram conferidos fora do Docker, numa cópia temporária, com Postgres embutido.
- **Comportamento local:** sem `PUBLIC_HTTP`/`HOST` e sem `--runtime`, o site continua exatamente como antes
  (`trustProxy: true` atrás da borda TLS local, `0.0.0.0`, migração sem GRANTs).
- **Projeto Railway antigo do site:** existe um projeto anterior (`noble-surprise`) que fez deploy deste repositório até
  27/10/2026 com Nixpacks e o `railway.json` da raiz. **Esse arquivo não foi alterado** e não há `Dockerfile` na raiz,
  para não mudar o build daquele projeto. A imagem nova fica em `deploy/railway/Dockerfile`. Não mexa no projeto antigo.
- **Correção de 19/11/2026 (1º deploy no `aevias-hipersistema`):** a Railway aplicou o **build** do `railway.json` da raiz ao serviço novo
  (saiu Nixpacks e falhou), e o campo Config-as-code do painel não pode mais ser preenchido. Por isso o `build` da raiz passou a ser
  `DOCKERFILE` + `deploy/railway/Dockerfile`. O `deploy` da raiz ficou igual, e `npm run migrate && npm start` funciona na imagem.
  Nos serviços novos vale o start command do painel (embrulho), como já acontece com o RH. O projeto antigo não faz deploy
  deste repositório desde 27/10 (GitHub Deployments); se voltar a fazer, sai pela imagem do Dockerfile.

## O que o Site é (levantamento)

- Fastify 5 + EJS (SSR), Postgres próprio, sem build de front. Páginas públicas anônimas e formulários (contato, currículo,
  relato de integridade, portal do titular LGPD, consentimento de cookies).
- **Painel `/admin` com login PRÓPRIO (C14)**: a tela é do site, mas a **senha é conferida no AUTH** (a mesma senha de todos os
  sistemas; o site não guarda nem compara senha). `admin_usuarios` é só o perfil (nome, e-mail, papel `admin`/`editor`, vínculo
  `auth_user_id`); a sessão fica em `admin_sessoes` (chaves do AUTH cifradas), cookie `__Host-sae_site_sessao`. O AUTH confirma
  a sessão a cada requisição (`/v1/authorize`); AUTH fora do ar = 503 no painel (sem login alternativo). Sem MFA.
- **Uploads:** currículos (PDF/DOC/DOCX até 5 MB) ficam no Postgres (`bytea`). **Nada é gravado em disco: sem volume.**
- Não depende de AUTH nem de RH para servir páginas e formulários.

## Serviços Railway

**O Config-as-code não é aplicado em serviço novo: configure tudo no painel com os valores abaixo.** Em
**Settings → Config-as-code**, deixe o campo vazio. **Nunca** aponte para o `railway.json` da raiz (é o do projeto antigo:
Nixpacks e `npm run migrate && npm start`). Se a Railway mostrar esse arquivo aplicado, remova-o. Os arquivos
`deploy/railway/site.json` e `deploy/railway/site-migrate.json` trazem os mesmos valores, só como referência.

| Campo no painel | `site` | `site-migrate` |
|---|---|---|
| Source | repo `afirmaevias-site`, branch `main` | o mesmo |
| Builder | Dockerfile | Dockerfile |
| **Dockerfile Path** (`RAILWAY_DOCKERFILE_PATH`) | `deploy/railway/Dockerfile` | `deploy/railway/Dockerfile` |
| Contexto | raiz do repositório (padrão) | raiz |
| `<COMANDO>` | `node dist/server.js` | `node dist/migrate.js --runtime` |
| **Custom Start Command** (digitar exatamente) | ver bloco 1 abaixo | ver bloco 2 abaixo |
| **Healthcheck Path** | `/health/live` (timeout 120 s) | **nenhum** (apague se vier preenchido) |
| **Restart Policy** | On Failure, 5 tentativas | **Never** |
| Replicas | 1 (limites de login e de formulário ficam em memória) | 1 |
| Portas | `8080` (`PORT`, HTTP atrás da borda). Opcional: `9557` (feed do RH, mTLS, só rede privada) | nenhuma |
| **Domínio público** | **sim**: Settings → Networking → Generate Domain, **porta-alvo `8080`** | não |
| Volume | nenhum | nenhum |
| Private Networking | ligado (host `site.railway.internal`) | ligado |

Bloco 1, Custom Start Command do `site`:

```sh
sh -c 'umask 077 && mkdir -p /tmp/arq && for v in $(env | grep -o "^[A-Z0-9_]*_CONTEUDO=" | tr -d =); do printenv "$v" > "/tmp/arq/$v"; done && exec node dist/server.js'
```

Bloco 2, Custom Start Command do `site-migrate`:

```sh
sh -c 'umask 077 && mkdir -p /tmp/arq && for v in $(env | grep -o "^[A-Z0-9_]*_CONTEUDO=" | tr -d =); do printenv "$v" > "/tmp/arq/$v"; done && exec node dist/migrate.js --runtime'
```

Imagem: `node:26-bookworm-slim` (a linha do `engines` e do CI; desde 05/12/2026, com o TLS pós-quântico do OpenSSL 3.5: ver `docs/CRIPTOGRAFIA-PQC.md`), `USER node` (UID 1000), `WORKDIR /app`. Tem `sh`, `grep`,
`tr`, `printenv` e `env` (conferidos no próprio build), e `/tmp` é gravável pelo `node`. Não precisa de `RAILWAY_RUN_UID`.

Saúde:
- `GET /health/live` (novo): só diz que o processo responde; não consulta banco, AUTH nem RH. É o healthcheck da Railway.
- `GET /health` (o de sempre): `SELECT 1` no banco. Serve de prontidão pela rede privada
  (`http://site.railway.internal:8080/health`).

## Postgres `pg-site`

- **New → Database → PostgreSQL**, nome `pg-site`, imagem `ghcr.io/railwayapp-templates/postgres-ssl:18` (major 18, como
  os demais). **Sem domínio público e sem TCP Proxy.** Em produção o site conecta com SSL (`rejectUnauthorized: false`,
  `src/db.ts`), que essa imagem aceita.
- No próprio `pg-site`, crie a variável `SITE_APP_PASSWORD` = segredo novo, 64 hex (`${{secret(64, "0123456789abcdef")}}`).
- Banco `afirmaevias` (o mesmo nome do local), papel de runtime `site_app`.

### SQL manual (Apêndice A do site; antes do primeiro `site-migrate`, como `postgres`)

Forma preferida, com a senha vinda da variável do próprio Postgres (nada de senha digitada nem colada):

```sh
railway ssh --service pg-site
psql -v ON_ERROR_STOP=1 -v pw="$SITE_APP_PASSWORD" -U "$PGUSER" -d postgres <<'SQL'
CREATE DATABASE afirmaevias ENCODING 'UTF8' TEMPLATE template0;
CREATE ROLE site_app LOGIN PASSWORD :'pw' NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
SQL
```

Se só houver a aba **Data/Query** do painel, rode o mesmo SQL trocando `:'pw'` por `'<valor de SITE_APP_PASSWORD>'`
(sem registrar o valor em lugar nenhum):

```sql
CREATE DATABASE afirmaevias ENCODING 'UTF8' TEMPLATE template0;
CREATE ROLE site_app LOGIN PASSWORD '<SENHA>' NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
```

**Depois da migração não há SQL manual:** o `site-migrate` aplica os GRANTs (`db/runtime.sql`) a cada deploy.

## Migração (`site-migrate`)

```sh
node dist/migrate.js --runtime
```

1. Aplica `db/schema.sql` (idempotente; cria `pgcrypto`, tabelas, funções e gatilhos), como o dono.
2. Com `--runtime`, aplica `db/runtime.sql`: confere que `site_app` existe e não tem superusuário, `CREATEDB`,
   `CREATEROLE`, replicação nem `BYPASSRLS` e não é dono de tabela; revoga `CREATE` no schema `public`; concede só
   `SELECT/INSERT/UPDATE/DELETE` nas tabelas, uso das sequences e `EXECUTE` nas funções. Tudo numa transação.
3. Publica a versão do aviso de privacidade e as áreas de vaga (configuração do feed do RH).
4. Sem `ADMIN_EMAIL` (não crie essa variável na Railway), **não cria perfil de admin**. `ADMIN_PASSWORD` não existe mais.
5. A migração do login central é **aditiva** (`auth_user_id`, `senha_hash` opcional, colunas de sessão): não apaga nem altera nenhum
   `senha_hash` existente, e a versão anterior do `site` continua funcionando se rodar depois dela.

- Idempotente: pode rodar a cada deploy. Termina com código 0 ("schema aplicado" e "privilegios do site_app aplicados").
- Sem o papel: para com "Papel site_app ausente" e código 1. A URL e a senha não aparecem no log.
- Aviso esperado no log do migrate: "SESSION_SECRET nao configurada" (o migrate não usa sessão; ignore, não copie o
  segredo para ele).
- Ordem: SQL do `pg-site` → `site-migrate` (Completed/Exit 0) → `site`.

## Variáveis

`pg-site` = o Postgres `pg-site`. As URLs de banco usam a rede privada.

### `site`

| Variável | Valor / origem | `_CONTEUDO`? |
|---|---|---|
| `NODE_ENV` | `production` (compartilhada) | não |
| `HOST` | `::` | não |
| `PORT` | `8080` | não |
| `PUBLIC_HTTP` | `1` (HTTP atrás da borda; confia em `TRUST_PROXY_HOPS` saltos de proxy) | não |
| `TRUST_PROXY_HOPS` | **opcional**, inteiro de 1 a 3; **padrão 2** (não crie a variável). Só vale com `PUBLIC_HTTP=1`; fora disso é ignorada. Valor inválido impede a partida ("TRUST_PROXY_HOPS inválido" no log). Ver "IP do cliente" abaixo | não |
| `DATABASE_URL` | `postgresql://site_app:${{pg-site.SITE_APP_PASSWORD}}@${{pg-site.PGHOST}}:${{pg-site.PGPORT}}/afirmaevias` | não |
| `SESSION_SECRET` | segredo novo, 64 hex (sem ela o painel desloga a cada deploy) | não |
| `SITE_URL` | `https://${{RAILWAY_PUBLIC_DOMAIN}}` (canonical, sitemap, robots e link dos avisos; ver pendência 3) | não |
| `PORTAL_CLIENTE_URL` | não é mais lida: o botão "Área do cliente" foi (retirado em 05/12/2026 a pedido do dono); pode ser apagada | não |
| `COMERCIAL_API_URL` | `https://comercial.railway.internal:9555` (conexão 1: contato vira lead no Comercial) | não |
| `COMERCIAL_MTLS_CA` | `/tmp/arq/COMERCIAL_MTLS_CA_CONTEUDO` (CA nova da Railway) | caminho; `COMERCIAL_MTLS_CA_CONTEUDO` (Fase 4) |
| `COMERCIAL_MTLS_CERT` | `/tmp/arq/COMERCIAL_MTLS_CERT_CONTEUDO` (cliente `URI:urn:aevias:service:institucional-api`) | caminho; `COMERCIAL_MTLS_CERT_CONTEUDO` (Fase 4) |
| `COMERCIAL_MTLS_KEY` | `/tmp/arq/COMERCIAL_MTLS_KEY_CONTEUDO` | caminho; `COMERCIAL_MTLS_KEY_CONTEUDO` (Fase 4) |
| `RESEND_API_KEY` | chave só de envio do Resend (segredo; gravada pelo coordenador). Ver "E-mail pelo Resend" abaixo | não |
| `EMAIL_FROM` | `SAE <sae@afirmaevias.com.br>` (único remetente; sem padrão no código). Sem esta ou sem `RESEND_API_KEY`, os avisos ficam na fila do banco e tudo segue no `/admin` | não |
| `EMAIL_CONTATO`, `EMAIL_RH`, `EMAIL_COMPLIANCE`, `EMAIL_ENCARREGADO` | opcionais: destinos dos avisos (padrão `comercial@` e, para LGPD e relato de integridade, `privacidade@afirmaevias.com.br`; `EMAIL_COMPLIANCE` = caixa do comitê, a definir pelo dono) | não |
| `RH_PUBLICO_URL` | **nova** (Trabalhe conosco, 01/12/2026): endereço público do AEVIAS RH, `https://rh.afirmaevias.com.br` (padrão em produção quando a variável não existe) ou `https://sae-rh.up.railway.app`. O servidor do site lê as vagas dali, e o navegador do candidato envia a candidatura para lá. Definida e vazia: o Trabalhe conosco mostra "vagas indisponíveis" e esconde o formulário. Ver "Trabalhe conosco" abaixo | não |
| `AUTH_INTERNAL_URL` | **login do `/admin`**: `${{shared.AUTH_INTERNAL_URL}}` (`https://auth.railway.internal:9446`). Reserva: `INTEGRACAO_AUTH_URL`. Sem ela (ou com certificado/CA inválidos) o painel responde 503 e o log mostra "login do painel desligado". Usa a identidade `institucional-api` (`COMERCIAL_MTLS_CA/CERT/KEY`, ou `INTEGRACAO_MTLS_CA`/`INTEGRACAO_CLIENT_CERT/KEY` se existirem), então a conexão 1 e o login compartilham o mesmo certificado | não |
| `WALLPAPER_STATS_TOKEN` | Painel Infra: o mesmo valor de todos os sistemas (gravado pelo coordenador); ver "Painel Infra" abaixo | não |

O `site` **pode subir antes da Fase 4**: sem os arquivos `COMERCIAL_MTLS_*`, a conexão 1 fica desligada (um aviso
"integração com o Comercial desligada" no log) e os contatos ficam só no `/admin`. Depois da Fase 4, um restart a liga.

**Troca da PKI para ML-DSA-65 (C24, 06/12/2026; `docs/CRIPTOGRAFIA-PQC.md`):** os nomes não mudam. `COMERCIAL_MTLS_CA_CONTEUDO`
(e `INTEGRACAO_MTLS_CA_CONTEUDO`, se o feed estiver ligado) pode trazer **dois PEM** (CA RSA antiga + CA ML-DSA nova) durante
a troca. Ao ler a configuração o site confere que `COMERCIAL_MTLS_CERT` foi emitido por **alguma** CA desse arquivo e que
`COMERCIAL_MTLS_KEY` é a chave dele; se não, a conexão 1 desliga com o aviso "... não foi emitido por nenhuma CA de ..." (o site
continua no ar e os leads ficam na fila). Por isso a CA antiga só sai depois que as folhas do `site` já são ML-DSA. O mTLS
interno só negocia `X25519MLKEM768` em TLS 1.3: o Comercial e o AUTH precisam estar no Node 26 / OpenSSL 3.5.

**Feed do RH (opcional; deixe DESLIGADO por ora).** O RH da Railway está configurado sem a fonte `institucional`
(`RH_PRODUCER_CODES=controle,laboratorio`; o `RAILWAY-PRONTO.md` do `aevias-rh` deixa Site/institucional fora do registry).
Sem `INTEGRACAO_PORT` nada sobe. Para ligar no futuro (decisão do dono), acrescente no `site`:

| Variável | Valor / origem | `_CONTEUDO`? |
|---|---|---|
| `INTEGRACAO_PORT` | `9557` | não |
| `INTEGRACAO_HOST` | `::` (o padrão do código é `127.0.0.1`, que não aceita a rede privada) | não |
| `INTEGRACAO_AUTH_URL` | `${{shared.AUTH_INTERNAL_URL}}` | não |
| `INTEGRACAO_MTLS_CA` | `/tmp/arq/INTEGRACAO_MTLS_CA_CONTEUDO` (CA nova da Railway: confere o `rh-collector` e o AUTH) | caminho; `INTEGRACAO_MTLS_CA_CONTEUDO` (Fase 4) |
| `INTEGRACAO_TLS_CERT` | `/tmp/arq/INTEGRACAO_TLS_CERT_CONTEUDO` (servidor, SAN `DNS:site.railway.internal`) | caminho; `INTEGRACAO_TLS_CERT_CONTEUDO` (Fase 4) |
| `INTEGRACAO_TLS_KEY` | `/tmp/arq/INTEGRACAO_TLS_KEY_CONTEUDO` | caminho; `INTEGRACAO_TLS_KEY_CONTEUDO` (Fase 4) |
| `INTEGRACAO_CLIENT_CERT/KEY` | não crie: o padrão já é o `COMERCIAL_MTLS_CERT/KEY` (identidade `institucional-api`) | não |

**IP do cliente atrás da borda (correção de 19/11/2026).** Medido em produção: a borda da Railway descarta o
`X-Forwarded-For` mandado pelo visitante e repassa `"<IP do cliente>, <IP da própria borda>"` (o último item,
`46.151.194.x`, varia e é da borda), e o par TCP é interno da Railway. Com 1 salto só (como na Fase 0) o `req.ip` era o
último item, ou seja, o IP da **borda**: era ele que ia para a trilha de auditoria, o login do `/admin`, os formulários
(contato, currículo, relato, LGPD, consentimento) e os limites por IP do `@fastify/rate-limit` (todos os visitantes
caíam no mesmo balde). Agora o site confia em `TRUST_PROXY_HOPS` saltos (padrão 2: o socket e a borda), e o IP do
cliente é o **penúltimo** item do `X-Forwarded-For`, o mesmo princípio do nginx do Controle (`aevias_controle` `7acde6f6`).
Com menos itens do que o necessário vale o mais à esquerda; sem o cabeçalho, o par TCP. `CF-Connecting-IP`, `X-Real-IP` e
`Forwarded` nunca são lidos. `TRUST_PROXY_HOPS=1` volta ao comportamento antigo (só se a borda mudar). Fora do modo
Railway (sem `PUBLIC_HTTP=1`) nada muda: `trustProxy: true`, como sempre. Código em `src/railway.ts` (`confiancaProxy`).

Não crie no `site`: `ADMIN_EMAIL`, `ADMIN_PASSWORD`, `ADMIN_NOME`, a credencial do dono
(`${{pg-site.PGUSER}}`/`PGPASSWORD`), `AEVIAS_SENHA_PADRAO`, `AUTH_MFA`, `COOKIE_INSECURE`. `AUTH_INTERNAL_URL` **é lida** (login do
painel, acima); `AUTH_ISSUER_URL` e `RH_INTERNAL_URL` não são lidas pelo site (as compartilhadas do projeto não atrapalham).
`SESSION_SECRET` agora também protege as sessões do painel (cifra as chaves do AUTH na linha da sessão, por HKDF-SHA256): sem ela as
sessões caem a cada deploy.

### `site-migrate`

| Variável | Valor / origem | `_CONTEUDO`? |
|---|---|---|
| `NODE_ENV` | `production` (compartilhada) | não |
| `DATABASE_URL` | `postgresql://${{pg-site.PGUSER}}:${{pg-site.PGPASSWORD}}@${{pg-site.PGHOST}}:${{pg-site.PGPORT}}/afirmaevias` (**o dono**; só aqui) | não |

O migrate do site lê `DATABASE_URL` (não `MIGRATION_DATABASE_URL`): no `site-migrate` ela é a credencial do dono, no `site`
é a do `site_app`. Nenhuma outra variável.

### Painel Infra (`GET /api/wallpaper/usuarios`, 25/11/2026)

- **Serviço que lê a variável:** só o `site` (no projeto `aevias-hipersistema` ele se chama `institucional`, domínio
  `sae-institucional.up.railway.app`). O `site-migrate` não lê.
- **Ordem:** `site-migrate` primeiro (cria `atividade_usuario_hora` e tira o `UPDATE` do `site_app` nela; sem SQL manual),
  depois o `site`/`institucional`. Se o `site` subir antes, o login segue normal (o registro falha em silêncio, com um
  aviso por hora no log) e a rota responde 503 até o migrate rodar.
- **Acesso:** direto pelo domínio público do serviço (não há proxy web/api no Site):
  `curl -s -H "Authorization: Bearer $WALLPAPER_STATS_TOKEN" https://sae-institucional.up.railway.app/api/wallpaper/usuarios`.
- **Contagem:** contas do painel `/admin` (`admin_usuarios.ativo`); visitantes, leads e candidatos não contam. Atividade é
  login ou requisição autenticada do painel, uma linha por conta e hora, descartada em 7 dias pela rotina de retenção.
- Sem a variável (ou com menos de 32 caracteres) a rota responde sempre 401. Sem log de acesso e fora do limite por IP.

### E-mail pelo Resend (26/11/2026)

- **Código:** todo e-mail sai por `src/email.ts` (SDK oficial `resend`, versão exata no `package.json`); o remetente é
  sempre o `EMAIL_FROM`. Hoje o único uso são os avisos à equipe (`src/notificacoes.ts`, fila `avisos_email_fila`).
  Não há SMTP. A variável antiga `EMAIL_REMETENTE` deixou de ser lida: apague-a do serviço se existir.
- **Serviço que lê:** só o `site` (no projeto: `institucional`). O `site-migrate` não envia e-mail e não precisa delas.
- **Ordem:** gravar `RESEND_API_KEY` e `EMAIL_FROM` e redeployar o `site`/`institucional`. Não há migração nova (o schema
  não mudou), então o `site-migrate` não precisa rodar por causa disto. A fila só liga na subida: sem as duas variáveis o
  log mostra "E-mail desligado (falta ...)" e os avisos esperam no banco; depois de gravá-las, um redeploy os envia.
- **Falha:** o erro do Resend vai para o log como `email_falhou` (nome, status e mensagem, sem a chave) e o aviso volta
  à fila com recuo até 1 h (`aviso_email_falhou`). O link do aviso usa o `SITE_URL` (pendência 3).
- **Teste de envio** (local, com as variáveis no processo): `node --import tsx scripts/testar-email.mjs <destinatário>...`
  imprime o id de cada mensagem ou o erro do Resend.

## Conexões do Site

| Direção | Destino / origem | Protocolo | Variáveis | Estado na Railway |
|---|---|---|---|---|
| Site → Comercial (conexão 1) | `comercial.railway.internal:9555`, `POST/GET/DELETE /api/integracao/v1/comercial/leads` | HTTPS mTLS, cliente `institucional-api`; o Comercial confere no AUTH `comercial.lead.create/read/delete` | `COMERCIAL_API_URL`, `COMERCIAL_MTLS_*` | pronto no código; depende da Fase 4 (certificado `institucional-api` não existe na PKI) |
| Site → AUTH | `auth.railway.internal:9446`, `POST /v1/service-authorize-peer` | HTTPS mTLS, cliente `institucional-api` | `INTEGRACAO_AUTH_URL` | só com o feed ligado |
| Site → AUTH (login do `/admin`) | `auth.railway.internal:9446`: `/v1/login/password`, `/v1/authorize` (a cada requisição), `/v1/login/refresh`, `/v1/login/logout`, `/v1/account/password` | HTTPS mTLS, cliente `institucional-api` (`login.password` e `authorize` no app `institucional`) | `AUTH_INTERNAL_URL` (+ `COMERCIAL_MTLS_*`) | ligado com a variável; sem ela o painel dá 503 |
| RH (`rh-collector`) → Site | `site.railway.internal:9557` (`/internal/capabilities`, `/api/integracao/v1/changes`, `snapshots`, `reconciliation`) | HTTPS mTLS; só a identidade `rh-collector` passa, e o AUTH confirma `feed.read`/`capabilities.read` no app `institucional` | `INTEGRACAO_*` | desligado (o RH não tem a fonte) |
| Site → Resend | `api.resend.com` (SDK oficial, `src/email.ts`) | HTTPS (API key só de envio) | `RESEND_API_KEY`, `EMAIL_FROM`; destinos `EMAIL_CONTATO`/`EMAIL_RH`/`EMAIL_COMPLIANCE`/`EMAIL_ENCARREGADO` | desligado sem a chave ou sem `EMAIL_FROM` |
| Site → Comercial (link) | — | — | — | retirado em 05/12/2026 a pedido do dono |

E-mail só pela API do Resend. Não há NPS, S&L, Projetos, Laboratório nem Controle. O Site não chama o RH (o RH é que puxa o feed). Login do
`/admin`: tela própria (C14), senha conferida no AUTH (linha acima).

## O que o AUTH precisa emitir e registrar (Fase 4; o `aevias-auth` não foi alterado)

A PKI da Railway (`aevias-auth/scripts/railway-pki.mjs`) não tem nada do Site: `CLIENT_IDS` não inclui
`institucional-api` e `SERVER_SERVICES` não inclui `site`. Para ligar as conexões:

1. **Conexão 1 (necessária para os contatos virarem lead):**
   - certificado de **cliente** `institucional-api`, SAN `URI:urn:aevias:service:institucional-api`, EKU `clientAuth`,
     assinado pela CA nova da Railway → `COMERCIAL_MTLS_CERT_CONTEUDO` / `COMERCIAL_MTLS_KEY_CONTEUDO` no `site`;
   - a CA da Railway → `COMERCIAL_MTLS_CA_CONTEUDO` no `site` (o Site confia nela para o servidor
     `comercial.railway.internal`; o Comercial confia nela para o cliente `institucional-api`);
   - no registro de serviços do AUTH (`AUTH_SERVICES_CONTEUDO`): `institucional-api` com o fingerprint SHA-256 do
     certificado novo e as capacidades `comercial.lead.create`, `comercial.lead.read` e `comercial.lead.delete` no app
     `comercial` (o Comercial chama `/v1/service-authorize-peer` com o par do Site; o RH só é consultado pelo próprio
     Comercial, com `service-context.read` da identidade dele);
   - em `railway-variaveis.mjs`: gravar esses três `_CONTEUDO` no serviço `site`.
2. **Feed do RH (só se o dono decidir ligar):**
   - certificado de **servidor** com SAN `DNS:site.railway.internal` → `INTEGRACAO_TLS_CERT_CONTEUDO` /
     `INTEGRACAO_TLS_KEY_CONTEUDO`; a CA → `INTEGRACAO_MTLS_CA_CONTEUDO`;
   - no AUTH: `rh-collector` com `feed.read` e `capabilities.read` no app `institucional`, e `institucional-api`
     autorizado a chamar `/v1/service-authorize-peer` para o app `institucional`;
   - no RH: fonte `institucional` com URL `https://site.railway.internal:9557` e `institucional` em `RH_PRODUCER_CODES`
     (hoje fora, pelo `RAILWAY-PRONTO.md` do RH).

Quem confia em quem: tudo pela CA nova da Railway. Site → Comercial e Site → AUTH: o Site apresenta `institucional-api`
e verifica os servidores `comercial.railway.internal`/`auth.railway.internal`. RH → Site: o Site apresenta
`site.railway.internal` e exige o cliente `rh-collector`.

## Primeiro administrador do painel

O painel não tem senha própria (é a do SAE, no AUTH). Com o banco vazio ninguém entra no `/admin` até o dono **designar** a
pessoa **e** o RH liberar o app `institucional` para ela (aba de sistemas da pessoa). Então, uma vez:

```sh
railway ssh --service site
node dist/admin-inicial.js --email <e-mail da pessoa> --nome "<nome>" --designacao "<quem designou, quando, por qual meio>"
# cria só o perfil (nome, e-mail, papel admin); nenhuma senha é pedida
```

- Roda com o `DATABASE_URL` do runtime (`site_app`). Não existe senha neste comando. No primeiro login o perfil é ligado à
  conta do AUTH pelo e-mail exato (`usuario.vinculado` na trilha).
- Recusa se já houver qualquer admin ativo, se o e-mail já existir, sem `--designacao` (10 a 200 caracteres) ou com opção
  desconhecida. Grava `usuario.criado` na trilha de auditoria com a designação (sem a senha).
- Os demais perfis (admin/editor) são criados por esse admin em `/admin/usuarios` (só nome, e-mail e papel; o RH libera o acesso).
  "Minha senha" troca a senha do SAE inteiro e encerra as sessões da pessoa em todos os sistemas.

## Domínio e endereços do WordPress antigo (07/12/2026)

- Desde 07/12/2026 o site responde em `https://afirmaevias.com.br` e `https://www.afirmaevias.com.br` (antes: WordPress na KingHost), com
  `SITE_URL=https://afirmaevias.com.br` (canonical, sitemap e `Sitemap:` do robots). O `institucional.afirmaevias.com.br` foi retirado.
- `src/redirecionamentos.ts` (instalado no `server.ts` antes das rotas) trata os endereços do WordPress, só no que daria 404:
  - barra no fim → **301** sem a barra, se a página existir (`/servicos/` → `/servicos`); não mexe em `/admin`, `/api`, estáticos nem POST;
  - mapa fixo, com ou sem barra → **301**: `/trabalhe-com-a-gente` → `/trabalhe-conosco`; `/clientes-e-cases` → `/servicos`;
    `/menu`, `/teste_menu`, `/sample-page`, `/2025/05/05/hello-world`, `/category/uncategorized`, `/feed`, `/comments/feed` → `/`;
    `/wp-sitemap.xml`, `/sitemap_index.xml` → `/sitemap.xml`;
  - `/wp-admin*`, `/wp-login.php`, `/xmlrpc.php`, `/wp-content/*`, `/wp-includes/*` → **410 Gone** (texto `Gone`);
  - `/?p=N`, `/?page_id=N` (e `cat`, `tag`, `author`, `attachment_id`) na home → **301** para `/` sem a query.
  Testes em `src/redirecionamentos.test.ts`. Para o Google trocar os resultados antigos, conferir no Search Console o sitemap novo.

## Pendências e decisões do dono

1. **Quem é o primeiro admin** do painel do Site na Railway (comando acima). Sem isso, ninguém entra no `/admin`.
2. **Fase 4:** emitir `institucional-api` (e, se for o caso, o servidor `site.railway.internal`) e registrar no AUTH,
   como descrito acima. Até lá, os contatos ficam só no `/admin` do Site.
3. **Site público duplicado:** o `site` terá domínio público com o mesmo conteúdo de `www.afirmaevias.com.br`, e os
   formulários gravam dados de quem os usar. Com `SITE_URL=https://${{RAILWAY_PUBLIC_DOMAIN}}` o canonical e o sitemap
   apontam para o domínio da Railway (risco de conteúdo duplicado em buscadores). Alternativa: `SITE_URL` com o domínio
   oficial (canonical para o site oficial; os links do aviso por e-mail iriam para lá). Decidir antes de divulgar.
4. **`PORTAL_CLIENTE_URL`:** resolvida: o botão "Área do cliente" foi (retirado em 05/12/2026 a pedido do dono) e a variável não é mais lida.
5. **Feed do RH:** ligar ou não a fonte `institucional` no RH da Railway (hoje fora).
6. **Avisos por e-mail:** `RESEND_API_KEY` e `EMAIL_FROM` no `site`/`institucional` (domínio `afirmaevias.com.br`
   verificado no Resend em 26/11/2026); confirmar que as caixas de destino existem e são as certas.
7. **Projeto Railway antigo (`noble-surprise`):** continua apontando para este repositório com o `railway.json` da raiz.
   Decidir se ele segue ativo; esta fase não o tocou.
8. `PUBLIC_HTTP=1` confia em `TRUST_PROXY_HOPS` saltos (padrão 2): pela borda pública o IP é o real (o penúltimo item
   do `X-Forwarded-For`, já que a borda descarta o do visitante); um serviço da rede privada que chamasse
   `site.railway.internal:8080` direto poderia escolher o IP de limite/trilha. Nenhum serviço faz isso.
9. Região, plano e backup do `pg-site` (o banco guarda currículos, relatos e pedidos LGPD): decisões do usuário.

## Diferenças em relação ao guia do Chrome

- O Site não está no guia: serviços novos `site` e `site-migrate`, Postgres novo `pg-site`, variável `SITE_APP_PASSWORD`.
- Dockerfile fora da raiz (`deploy/railway/Dockerfile`), para não alterar o projeto Railway antigo do Site.
- O `site-migrate` usa `DATABASE_URL` (dono), não `MIGRATION_DATABASE_URL`.
- Healthcheck `/health/live` na porta `8080`; o domínio público aponta para `8080`.

## Commit do código

- Fase 0: `2058ae7`
- IP do cliente atrás da borda (`TRUST_PROXY_HOPS`, padrão 2): ver o `git log` de `src/railway.ts`.
- E-mail pelo Resend (SDK, `EMAIL_FROM`): ver o `git log` de `src/email.ts`.

## Trabalhe conosco (01/12/2026)

Pedido do dono: "Trabalhe conosco" no menu do topo, com as vagas que o RH publica, a página da vaga, a candidatura e o banco
de talentos. Detalhes em `docs/arquitetura/05-terceiros-e-sistemas-relacionados.md` ("AEVIAS RH: Trabalhe conosco").

- **Sem migração no site.** A tabela `candidaturas` deixa de receber linha nova (o currículo vai direto ao RH) e segue com o
  descarte de 12 meses. Política de privacidade **1.4** (`config.versaoPolitica = 2026-12-01`): quem já escolheu os cookies vê o
  banner de novo, e o lead do Comercial passa a levar `privacy_version` `2026-12-01`.
- **Ordem:** o **RH primeiro** (migração 085 + `RH_SITE_ORIGENS` com os endereços deste site, `RAILWAY-PRONTO.md` do RH,
  seção 10). Depois o `institucional` com `RH_PUBLICO_URL`. Se o site subir antes, o Trabalhe conosco mostra "Não conseguimos
  carregar as vagas agora" e esconde o formulário; o resto do site não muda.
- **Endereços do site que o RH precisa liberar** (`RH_SITE_ORIGENS` no `rh`): `https://www.afirmaevias.com.br`,
  `https://afirmaevias.com.br`, `https://sae-institucional.up.railway.app`. O `https://institucional.afirmaevias.com.br` foi retirado em 07/12/2026 (pode sair da lista). Endereço
  fora da lista: a página abre, mas a candidatura dá 403.
- **Conferência:** `/trabalhe-conosco` mostra o banco de talentos com as 8 áreas; publicada uma vaga no RH, ela aparece em até
  60 s (cache), com a página `/trabalhe-conosco/vagas/<n>`; a candidatura de teste (dados fictícios) aparece no RH em
  Trabalhe conosco > Candidaturas do site; a CSP de `/trabalhe-conosco` tem a origem do RH em `connect-src` e `form-action`.
