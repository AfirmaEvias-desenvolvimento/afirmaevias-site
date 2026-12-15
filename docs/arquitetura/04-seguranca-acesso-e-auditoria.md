# 04 — Segurança, acesso e auditoria

> Fontes: `src/auth.ts`, `src/audit.ts`, `src/routes/admin.ts`,
> `src/server.ts`, `src/cabecalhos.ts`, `src/utils.ts` e `db/schema.sql`.

## Autenticação do painel

```mermaid
sequenceDiagram
  participant E as Equipe
  participant S as Site
  participant B as PostgreSQL
  participant C as Contas centrais (mTLS)
  E->>S: POST /admin/login (e-mail e senha)
  S->>B: Confere o freio por conta
  S->>C: /v1/login/password (a senha só vai até aqui)
  S->>C: /v1/authorize
  S->>B: Vincula o perfil (1º login), grava sessão cifrada
  S-->>E: Cookie __Host-sae_site_sessao (identificador aleatório)
  E->>S: Requisição com cookie
  S->>C: renova a chave, se perto de vencer, e /v1/authorize (sem cache)
  S->>B: Perfil local ativo (papel admin ou editor)
```

**A senha não é conferida no site.** O login é o "login próprio C14": o backend envia e-mail e senha ao AUTH por mTLS
(identidade `institucional-api`, `src/auth-cliente.ts`) e a senha existe só em memória durante a chamada (nunca em log, banco,
auditoria, mensagem de erro nem resposta). É a mesma senha de todos os sistemas do SAE. As chaves de acesso e de renovação que o
AUTH devolve ficam no servidor, cifradas (AES-256-GCM, chave derivada por HKDF-SHA256 do `SESSION_SECRET`) em
`admin_sessoes.tokens_enc`; o navegador recebe só um identificador aleatório de 256 bits no cookie `__Host-sae_site_sessao`
(host-only, `HttpOnly`, `Secure`, `SameSite=Lax`), e o banco guarda apenas o SHA-256 dele. A sessão vale no máximo 24 horas e nunca
além do fim da sessão central. A cada requisição o site renova a chave (se faltar menos de 30 s), chama `/v1/authorize` (sem cache
positivo) e só então consulta o perfil local: 4xx do AUTH apaga a sessão local; AUTH fora do ar responde 503 e nega o acesso (não há
login alternativo). Trocar a senha em qualquer sistema derruba a sessão do painel na próxima requisição.

`admin_usuarios` é só o perfil (nome, e-mail, papel `admin`/`editor`, `ativo`, `auth_user_id`). O acesso ao painel é liberado pelo RH
(aba de sistemas da pessoa, app `institucional`); no primeiro login bem-sucedido o perfil ATIVO e ainda sem vínculo é ligado à conta
pelo e-mail exato (`usuario.vinculado` na trilha). Perfil inativo, sem perfil ou sem acesso ao app recebem a mesma resposta genérica
(e a sessão recém-aberta no AUTH é encerrada). A coluna legada `senha_hash` não é lida nem gravada. "Minha senha" chama
`/v1/account/password` com a chave da sessão e a senha atual; o AUTH revoga todas as sessões da pessoa e o painel apaga as locais.
Toda requisição que altera algo só vale da própria origem (`Sec-Fetch-Site`, com `Origin` como reserva).

O login recebe limite de dez requisições por IP em 15 minutos. Há ainda freio
após oito falhas por e-mail em 15 minutos, persistido no banco (com a conta freada o AUTH nem é consultado), e o AUTH limita por
conta e por IP. A resposta de falha é genérica para freio, senha errada, e-mail inexistente e conta sem acesso.
O plugin de limite por IP usa armazenamento padrão em memória do processo.

Painel Infra: quando a sessão é reconhecida (`autenticador.sessao`) e no login,
`src/auth.ts` marca a conta como ativa na hora corrente em `atividade_usuario_hora`
(id da conta e hora; uma gravação por conta e hora, sem segurar a resposta). A rota
`GET /api/wallpaper/usuarios` não usa sessão: só o Bearer `WALLPAPER_STATS_TOKEN`,
comparado em tempo constante; sem a variável ou com menos de 32 caracteres, sempre 401.
Ela fica fora do limite por IP, não gera log de acesso e devolve só contagens.

## Permissões efetivas

| Ação | Editor ativo | Admin ativo |
|---|---|---|
| Listar e ler as cinco coleções, incluindo relatos | Sim | Sim |
| Alterar status e campos de atendimento permitidos | Sim | Sim |
| Baixar currículo e exportar CSV | Sim | Sim |
| Consultar auditoria e lista de usuários | Sim | Sim |
| Trocar a própria senha | Sim | Sim |
| Excluir registro de coleção | Não | Sim |
| Criar, ativar e desativar usuários | Não | Sim |

As restrições são conferidas nos handlers. Não há papel específico de compliance,
isolamento por regional ou autenticação em dois fatores no código deste site.
O administrador não pode desativar a própria conta pela rota de alternância.

## Entrada, arquivos e saída

`limpar` normaliza quebras de linha, remove controles, corta espaços e limita
comprimento. Não é sanitizador completo de HTML: a saída deve continuar escapada
nas views. SQL usa parâmetros para valores; identificadores das coleções vêm
do mapa interno e são conferidos na inicialização.

Uploads têm limite de um arquivo de 5 MiB, conferência de tipo e bytes iniciais.
Isso não realiza análise antivírus. O download exige login, usa
`Content-Disposition: attachment` e codifica o nome com suporte a UTF-8.
O CSV protege células que poderiam ser interpretadas como fórmula.

Formulários públicos têm limite de oito envios por IP em dez minutos; a escolha
de cookies permite 30 registros e a consulta de protocolo, 20, no mesmo período.
`global: false` no plugin significa que outras rotas não herdam automaticamente
um limite global. O limite do corpo HTTP é o tamanho máximo do upload mais 512 KiB.

## Cabeçalhos e origem

O servidor define CSP, `nosniff`, `X-Frame-Options: SAMEORIGIN`, política de
referência, isolamento de origens e bloqueio de câmera, microfone e geolocalização
(`cabecalhosDeSeguranca` em `src/cabecalhos.ts`, ligado pelo `src/server.ts`).
A CSP base restringe recursos, formulários e conexões à própria origem, em todas as rotas;
detalhes no [mapa de terceiros](05-terceiros-e-sistemas-relacionados.md).

`Cross-Origin-Resource-Policy` é `same-origin` em tudo, menos nas imagens de
`/email/` (`public/email/`, hoje só `logo-afirma-evias.png`), que saem com
`cross-origin`: os e-mails do AUTH e do Comercial as mostram por `<img>`, e o
webmail aberto no navegador as carrega de outra origem. A exceção vale só para
resposta `image/*` nesse prefixo; a 404 de `/email/` e o resto do site seguem
`same-origin`, e a CSP não muda (`src/estaticos.test.ts`).

Em produção há HSTS de um ano com subdomínios. A aplicação usa `trustProxy: true`:
o IP registrado depende da cadeia de proxies e dos cabeçalhos encaminhados.
A topologia efetiva deve ser conferida na hospedagem ao alterar DNS/proxy.

## Auditoria

São registrados login bem-sucedido/falho/freado, logout, atualização e exclusão
de registro, download de currículo, exportação, troca de senha e criação ou
alternância de usuário. O evento inclui ator quando disponível, ação, entidade,
ID, detalhes, IP e data.

A abertura simples de lista ou detalhe não chama `registrarAuditoria`. Portanto,
a trilha implementada não é um registro de toda leitura. O schema não possui
encadeamento de hash ou trigger de imutabilidade como o Controle.

`registrarAuditoria` propaga erros do banco. Atualizações de dados e gravação do
evento são chamadas separadas, sem transação conjunta nesses handlers; uma falha
de auditoria pode retornar erro após a alteração principal já ter ocorrido.
A trilha está sujeita ao descarte de 12 meses descrito no
[capítulo 03](03-banco-de-dados-e-retencao.md).
