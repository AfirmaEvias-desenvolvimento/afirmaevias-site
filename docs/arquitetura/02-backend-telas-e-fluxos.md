# 02 — Backend, telas e fluxos

> Fontes: `src/routes/site.ts`, `src/routes/forms.ts`, `src/routes/admin.ts`
> `src/server.ts` e `src/estaticos.ts`.

## Rotas públicas

| Método e rota | Função |
|---|---|
| `GET /` | Home, serviços e vitrine dos aplicativos |
| `GET /afirma-evias` | História e apresentação da empresa |
| `GET /servicos` | Áreas de atuação |
| `GET /aplicativo` | Apresentação dos aplicativos, com imagens locais |
| `GET /acreditacao-e-certificacao` | Certificação e conteúdo institucional |
| `GET /programa-de-integridade` | Programa, link externo e formulário direto |
| `GET /trabalhe-conosco` | Trabalhe conosco (01/12/2026): texto curto, vagas que o RH publicou (filtro por área e local, por GET e na hora com JavaScript) e o banco de talentos. Sem vaga, só o banco. Vagas e áreas lidas do AEVIAS RH (`src/carreiras.ts`, cache de 60 s) |
| `GET /trabalhe-conosco/vagas/:vaga` | Página da vaga (`12` ou `12-titulo`), com seções, etapas, "Candidatar-se", formulário e JSON-LD `JobPosting`. Vaga fora do ar: 404 com links para as vagas e o banco |
| `GET /trabalhe-conosco/retorno` | Volta do formulário enviado sem JavaScript (o RH responde 303 para cá com `r=ok-vaga`, `ok-banco`, `dados`, `curriculo`, `limite`, `vaga-encerrada` ou `erro`); não indexável |
| `GET /trabalhe-com-a-gente` | Endereço antigo: 301 para `/trabalhe-conosco` |
| `GET /contato` | Formulário, endereços e canais de atendimento |
| `GET /politica-de-privacidade` | Política e informações de cookies |
| `GET /termos-de-uso` | Termos publicados |
| `GET /portal-do-titular` | Pedido de titular |
| `GET /acessibilidade` | Declaração de acessibilidade |
| `GET /protocolo/:codigo` | Consulta limitada do andamento de um protocolo |
| `GET /robots.txt` e `GET /sitemap.xml` | Orientação de rastreamento e mapa público |
| `GET /health` | Executa `SELECT 1` e responde `{ ok: true }` |
| `GET /email/logo-afirma-evias.png` | Logotipo horizontal (440 px, fundo transparente) que os e-mails do AUTH e do Comercial mostram. Estático de `public/email/`, sem sessão, `image/png`, cache de 365 dias em produção e CORP `cross-origin` (`src/cabecalhos.ts`). Não remover nem renomear: e-mails já enviados apontam para ele |
| `POST /contato` | Grava contato comercial |
| `POST /trabalhe-com-a-gente` | Desde 01/12/2026 não grava mais nada: 303 para `/trabalhe-conosco#banco-de-talentos`. A candidatura vai do navegador **direto ao RH** (`POST <RH_PUBLICO_URL>/api/publico/candidaturas`), e o site não recebe nem guarda o currículo |
| `POST /programa-de-integridade` | Grava relato direto e gera protocolo `INT` |
| `POST /portal-do-titular` | Grava solicitação e gera protocolo `LGPD` |
| `POST /api/consentimento` | Registra a escolha de cookies; retorna JSON |
| `GET /api/wallpaper/usuarios` | Painel Infra: só números das contas do `/admin` (total ativo, ativas em 24 h, série por hora). Exige `Authorization: Bearer <WALLPAPER_STATS_TOKEN>`; sem a variável (ou com menos de 32 caracteres) responde sempre 401. Cache de 60 s, sem log de acesso e fora do limite por IP (`src/wallpaper.ts`) |

O sitemap contém 12 páginas institucionais (com `/trabalhe-conosco` no lugar de `/trabalhe-com-a-gente`) e as vagas no ar; não inclui o painel
nem consultas de protocolo. `robots.txt` desautoriza `/admin`, mas não substitui
a autenticação. Rotas inexistentes e erros recebem páginas próprias.

## Fluxo de envio

```mermaid
sequenceDiagram
  participant V as Visitante
  participant F as Fastify
  participant B as PostgreSQL
  participant R as Resend
  V->>F: POST com campos / arquivo
  F->>F: Limitar, normalizar e validar
  F->>B: INSERT parametrizado
  B-->>F: Registro salvo
  F-->>V: HTML com confirmação e protocolo quando aplicável
  Note over F,R: Aviso iniciado após a gravação, sem aguardar entrega
  F->>R: Aviso opcional para a equipe
```

Erros de validação retornam HTTP 400 com mensagens e valores para correção.
O contato tem filtro antispam em camadas (`src/antispam.ts`, regras em
`04-seguranca-acesso-e-auditoria.md`): campo escondido `website`, ficha assinada com tempo mínimo,
conteúdo de robô e cota por IP. O descarte é silencioso (mesma página de sucesso, nada gravado). Contato e candidatura exigem aceite; o pedido de titular
exige confirmação de titularidade. O relato direto permite anonimato e não
grava nome ou e-mail quando a opção anônima está selecionada.

O currículo é obrigatório, aceita PDF/DOC/DOCX até 5 MiB e tem conferência de
tipo, extensão e assinatura inicial do arquivo. A candidatura usa multipart;
os demais formulários usam campos convencionais. Não há envio do arquivo à Resend.

## Protocolos

`src/utils.ts` gera `PREFIXO-AAAA-XXXXXX` com três bytes aleatórios. O banco exige
unicidade. A consulta pública expõe protocolo, status e datas; para LGPD inclui
o tipo e o prazo. Não retorna nome, e-mail, texto do pedido, relato ou resposta
interna. Quem possui o código consegue consultar esses metadados.

O prazo da solicitação LGPD nasce no banco como `now() + interval '15 days'`.
O painel destaca pedidos abertos com prazo inferior a cinco dias, incluindo
os vencidos. O prazo é um comportamento do produto; não há envio automático de
resposta ao titular.

## Painel administrativo

Todas as rotas abaixo usam o prefixo `/admin`. As coleções são `contatos`,
`candidaturas`, `relatos`, `lgpd` e `consentimentos`.

| Método e caminho após o prefixo | Comportamento |
|---|---|
| `GET /login`, `POST /login` | Entrada com e-mail e senha |
| `POST /sair` | Encerra a sessão |
| `GET /` | Indicadores e registros recentes |
| `GET /dados/:colecao` | Busca, filtro e paginação de 25 registros |
| `GET /dados/:colecao/:id` | Detalhe sem carregar colunas binárias |
| `POST /dados/:colecao/:id` | Atualiza status, observação ou resposta aplicável |
| `POST /dados/:colecao/:id/excluir` | Exclusão definitiva, somente admin |
| `GET /dados/candidaturas/:id/arquivo` | Download autenticado do currículo |
| `GET /dados/:colecao/exportar.csv` | Exporta até 5.000 registros da coleção |
| `GET /auditoria` | Eventos em páginas de 50 registros |
| `GET /usuarios` | Lista de usuários e tela de alteração da própria senha |
| `POST /usuarios` | Criação de usuário, somente admin |
| `POST /usuarios/:id/alternar` | Ativa/desativa usuário, somente admin |
| `POST /minha-senha` | Troca a própria senha e encerra as sessões da conta |

A exportação usa as colunas declaradas em `colecoes`, ordena pelos registros
mais recentes e não aplica os filtros da tela de listagem. As respostas de LGPD
e integridade são armazenadas no banco; o handler de atualização não as envia
por e-mail. Marcar LGPD como atendida ou recusada preenche `respondida_em`.
