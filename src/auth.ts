// Login do painel /admin. A SENHA NÃO É CONFERIDA AQUI: ela vai, por mTLS, ao sistema central de contas (a mesma senha de todos
// os sistemas do SAE; trocar em um vale em todos), no modelo "login próprio C14" que os demais sistemas já usam (BFF):
//
//  - login: e-mail e senha -> /v1/login/password. A resposta traz chaves opacas (acesso e renovação) que ficam NO SERVIDOR,
//    cifradas (AES-256-GCM) na linha da sessão; o navegador recebe só um identificador aleatório de 256 bits num cookie
//    `__Host-` (host-only, HttpOnly, Secure, SameSite=Lax), e o banco guarda apenas o SHA-256 desse identificador;
//  - a CADA requisição: renova as chaves se estiverem perto de vencer, confirma em /v1/authorize (sem cache positivo) e só
//    então olha o perfil local (papel admin/editor, conta ativa). 4xx do sistema central = sessão local apagada e novo login;
//    sistema central fora do ar = 503 e acesso negado (nunca login alternativo);
//  - a sessão local vale no máximo 24 h e nunca além do fim da sessão central;
//  - o perfil local (admin_usuarios) é só autoria/papel: o vínculo com a conta central (auth_user_id) é feito no primeiro login
//    bem-sucedido, pelo e-mail exato, só com perfil ATIVO ainda sem vínculo (nada de auto-cadastro).
//
// A senha só existe em memória durante a chamada: não entra em log, banco, auditoria, mensagem de erro nem resposta.
import type { FastifyReply, FastifyRequest } from 'fastify';
import type pg from 'pg';
import { consultar, consultarUm, pool } from './db.js';
import { config } from './config.js';
import { registrarAuditoria } from './audit.js';
import { criarRegistroAtividade } from './wallpaper.js';
import { ErroAuth, chamadorMtls, criarServicosAuth, ipParaAuth, lerConfigAuth, mapearFalha, type ServicosAuth } from './auth-cliente.js';
import { ID_SESSAO, SESSAO_MAX_S, cifrar, decifrar, novoIdSessao, sha256, subchaveSessao, type EstadoSessao } from './auth-sessao.js';
import { ipDe } from './ip-cliente.js';

/** Cookie de sessão (prefixo __Host-: só HTTPS, sem Domain, Path=/). Substitui o antigo `ae_sessao`, que deixa de valer. */
export const COOKIE_SESSAO = '__Host-sae_site_sessao';
const COOKIE_LEGADO = 'ae_sessao';
const COOKIE_OPCOES = { path: '/', httpOnly: true, secure: true, sameSite: 'lax' as const };
/** As chaves de acesso duram 5 minutos: renova quando faltar menos que isto. */
const RENOVAR_ANTES_MS = 30_000;

export type UsuarioAdmin = {
  id: string;
  nome: string;
  email: string;
  papel: string;
  ativo: boolean;
  /** preenchidos por requisição no painel (routes/admin.ts, `acessosDoPainel`): o que este papel pode abrir */
  verDados?: boolean;
  verRelatos?: boolean;
};

/** Sessão reconhecida na requisição: o perfil local e o estado cifrado (as chaves do sistema central ficam no servidor). */
export type SessaoAdmin = { usuario: UsuarioAdmin; hash: string; estado: EstadoSessao };

export type ResultadoEntrada =
  | { ok: true; usuario: UsuarioAdmin }
  /** negado: senha errada, conta sem acesso ao painel, perfil inativo ou inexistente: tudo igual para quem digita */
  | { ok: false; motivo: 'negado' | 'limite' | 'indisponivel' };

export type ResultadoTroca = 'ok' | 'senha_atual' | 'recusada' | 'limite' | 'sessao';

type Banco = Pick<pg.Pool, 'query' | 'connect'>;

export type OpcoesAutenticador = {
  /** null = sistema central não configurado: ninguém entra e a resposta é 503 (sem login alternativo) */
  servicos: ServicosAuth | null;
  banco: Banco;
  /** chave de 32 bytes que cifra as chaves do sistema central na linha da sessão (subchaveSessao) */
  chave: Buffer;
  agora?: () => number;
  registrarAtividade?: (usuarioId: string) => void;
};

const COLUNAS_USUARIO = 'id, nome, email, papel, ativo';

// transitório (rede, 5xx, limite do sistema central): a sessão local FICA e a resposta é 503
const transitorio = (e: ErroAuth) => e.status >= 500 || e.status === 429;

export function criarAutenticador(opcoes: OpcoesAutenticador) {
  const { servicos, banco, chave } = opcoes;
  const agora = opcoes.agora ?? Date.now;
  const registrarAtividade = opcoes.registrarAtividade ?? criarRegistroAtividade(banco);
  const porRequisicao = new WeakMap<object, Promise<SessaoAdmin | null>>();

  const idDoCookie = (req: FastifyRequest): string | null => {
    const valor = req.cookies?.[COOKIE_SESSAO];
    return typeof valor === 'string' && ID_SESSAO.test(valor) ? valor : null;
  };
  const gravarCookie = (reply: FastifyReply, id: string, segundos: number) =>
    reply.setCookie(COOKIE_SESSAO, id, { ...COOKIE_OPCOES, maxAge: Math.max(1, Math.min(SESSAO_MAX_S, Math.floor(segundos))) });
  const limparCookies = (reply: FastifyReply) => {
    reply.clearCookie(COOKIE_SESSAO, COOKIE_OPCOES);
    reply.clearCookie(COOKIE_LEGADO, { path: '/' });
  };
  const apagar = async (db: Pick<Banco, 'query'>, hash: string) => {
    await db.query('DELETE FROM admin_sessoes WHERE token = $1', [hash]);
  };
  /** Encerra no sistema central sem falhar: a sessão local já deixou de valer, então o erro aqui não muda nada. */
  const sairNoAuth = async (e: Pick<EstadoSessao, 'access_key' | 'refresh_key'>) => {
    try {
      await servicos?.sair({ access_key: e.access_key, refresh_key: e.refresh_key });
    } catch {
      /* fora do ar ou já encerrada */
    }
  };

  /** Sessão local (com renovação das chaves, se perto de vencer), depois /v1/authorize e só então o perfil. */
  async function resolver(req: FastifyRequest): Promise<SessaoAdmin | null> {
    const id = idDoCookie(req);
    if (!id) return null;
    // há sessão no navegador e ninguém para confirmá-la: 503, nunca "confia no que está no banco"
    if (!servicos) throw new ErroAuth(503, 'core_unavailable');
    const hash = sha256(id);
    let estado: EstadoSessao | null = null;
    let usuarioId = '';
    const cx = await banco.connect();
    try {
      await cx.query('BEGIN');
      // FOR UPDATE: a renovação é rotativa (refresh reusado derruba a sessão central), então duas requisições não renovam juntas
      const linha = (
        await cx.query(
          `SELECT usuario_id, auth_user_id, tokens_enc FROM admin_sessoes
            WHERE token = $1 AND expira_em > now() AND tokens_enc IS NOT NULL FOR UPDATE`,
          [hash]
        )
      ).rows[0];
      estado = linha ? decifrar(chave, linha.tokens_enc) : null;
      if (!linha || !estado || estado.auth_user_id !== linha.auth_user_id) {
        await cx.query('ROLLBACK');
        await apagar(banco, hash);
        return null;
      }
      usuarioId = linha.usuario_id;
      if (!(Date.parse(estado.access_expires_at) - agora() >= RENOVAR_ANTES_MS)) {
        const novo = await servicos.renovar(estado.refresh_key);
        estado = { ...estado, ...novo };
        await cx.query(
          `UPDATE admin_sessoes SET tokens_enc = $2, auth_expira_em = $3, expira_em = LEAST(expira_em, $3::timestamptz) WHERE token = $1`,
          [hash, cifrar(chave, estado), novo.session_expires_at]
        );
      }
      await cx.query('COMMIT');
    } catch (e) {
      await cx.query('ROLLBACK').catch(() => {});
      if (!(e instanceof ErroAuth)) throw e; // falha de banco: erro 500 de verdade, com log
      if (transitorio(e)) throw new ErroAuth(503, e.code);
      // renovação recusada (sessão revogada/expirada no sistema central): a sessão local morre junto
      await apagar(banco, hash);
      return null;
    } finally {
      cx.release();
    }

    try {
      const a = await servicos.autorizar(estado.access_key);
      if (a.subject.auth_user_id !== estado.auth_user_id) throw new ErroAuth(401, 'session_invalid');
    } catch (e) {
      const erro = mapearFalha(e);
      if (transitorio(erro)) throw new ErroAuth(503, erro.code);
      // 401/403 do sistema central (senha trocada, acesso retirado, conta bloqueada): a sessão local cai na hora
      await apagar(banco, hash);
      await sairNoAuth(estado);
      return null;
    }

    const perfil = await consultarUsuario(banco, usuarioId, estado.auth_user_id);
    if (!perfil || !perfil.ativo) {
      await apagar(banco, hash);
      await sairNoAuth(estado);
      return null;
    }
    registrarAtividade(perfil.id);
    return { usuario: perfil, hash, estado };
  }

  /** Uma resolução por requisição (várias chamadas não repetem a cadeia); nunca entre requisições: não há cache positivo. */
  function sessao(req: FastifyRequest): Promise<SessaoAdmin | null> {
    let p = porRequisicao.get(req);
    if (!p) porRequisicao.set(req, (p = resolver(req)));
    return p;
  }

  /**
   * Vínculo do perfil com a conta central. Primeiro por auth_user_id; se ainda não existe, pelo e-mail exato (minúsculo) de um
   * perfil ATIVO sem vínculo, e só se ele continuar sem vínculo no instante do UPDATE (atômico). Grava `usuario.vinculado`.
   */
  async function vincular(authUserId: string, email: string): Promise<UsuarioAdmin | null> {
    const cx = await banco.connect();
    try {
      await cx.query('BEGIN');
      let perfil: UsuarioAdmin | null = (await cx.query(`SELECT ${COLUNAS_USUARIO} FROM admin_usuarios WHERE auth_user_id = $1`, [authUserId])).rows[0] ?? null;
      if (!perfil) {
        const v = await cx.query(
          `UPDATE admin_usuarios SET auth_user_id = $1
            WHERE lower(email) = $2 AND ativo AND auth_user_id IS NULL
        RETURNING ${COLUNAS_USUARIO}`,
          [authUserId, email]
        );
        if (v.rows[0]) {
          perfil = v.rows[0] as UsuarioAdmin;
          await registrarAuditoria({ usuario: perfil, acao: 'usuario.vinculado', entidade: 'admin_usuarios', entidadeId: perfil.id, detalhes: { por: 'email' } }, cx);
        } else {
          // outro login da mesma pessoa pode ter vinculado um instante antes: relê
          perfil = (await cx.query(`SELECT ${COLUNAS_USUARIO} FROM admin_usuarios WHERE auth_user_id = $1`, [authUserId])).rows[0] ?? null;
        }
      }
      await cx.query('COMMIT');
      return perfil && perfil.ativo ? perfil : null;
    } catch (e) {
      await cx.query('ROLLBACK').catch(() => {});
      if ((e as { code?: string }).code === '23505') return null; // a conta central já está em outro perfil
      throw e;
    } finally {
      cx.release();
    }
  }

  async function entrar(req: FastifyRequest, reply: FastifyReply, email: string, senha: string): Promise<ResultadoEntrada> {
    if (!servicos) return { ok: false, motivo: 'indisponivel' };
    // formato fora do contrato (vazio, grande demais): é recusa de quem digitou, sem gastar chamada
    if (!senha || senha.length > 1024 || !email || email.length > 254) return { ok: false, motivo: 'negado' };
    let r;
    try {
      r = await servicos.senha(email, senha, ipParaAuth(ipDe(req)));
    } catch (e) {
      const erro = mapearFalha(e);
      if (erro.status === 429) return { ok: false, motivo: 'limite' };
      return { ok: false, motivo: erro.indisponivel ? 'indisponivel' : 'negado' };
    }
    // daqui em diante existe uma sessão aberta no sistema central: todo caminho que não vira sessão do painel a encerra
    const chaves = { access_key: r.access_key, refresh_key: r.refresh_key };
    try {
      const a = await servicos.autorizar(r.access_key);
      if (a.subject.auth_user_id !== r.auth_user_id) throw new ErroAuth(401, 'session_invalid');
      const usuario = await vincular(r.auth_user_id, r.email.trim().toLowerCase());
      if (!usuario) {
        await sairNoAuth(chaves);
        return { ok: false, motivo: 'negado' };
      }
      const id = novoIdSessao();
      const estado: EstadoSessao = {
        auth_user_id: r.auth_user_id,
        email: r.email.trim().toLowerCase(),
        auth_time: r.auth_time,
        access_key: r.access_key,
        access_expires_at: r.access_expires_at,
        refresh_key: r.refresh_key,
        session_expires_at: r.session_expires_at
      };
      const anterior = idDoCookie(req);
      const cx = await banco.connect();
      let segundos: number;
      try {
        await cx.query('BEGIN');
        const velha = anterior ? (await cx.query('DELETE FROM admin_sessoes WHERE token = $1 RETURNING tokens_enc', [sha256(anterior)])).rows[0] : null;
        await cx.query('DELETE FROM admin_sessoes WHERE expira_em < now() OR tokens_enc IS NULL');
        // nunca além de 24 h nem do fim da sessão do sistema central
        const nova = await cx.query(
          `INSERT INTO admin_sessoes (token, usuario_id, auth_user_id, tokens_enc, auth_expira_em, ip, user_agent, expira_em)
           VALUES ($1, $2, $3, $4, $5, $6, $7, LEAST($5::timestamptz, now() + make_interval(secs => $8)))
        RETURNING extract(epoch FROM expira_em - now()) AS segundos`,
          [sha256(id), usuario.id, r.auth_user_id, cifrar(chave, estado), r.session_expires_at, ipDe(req), String(req.headers['user-agent'] ?? '').slice(0, 400), SESSAO_MAX_S]
        );
        segundos = Number(nova.rows[0].segundos);
        await cx.query('UPDATE admin_usuarios SET ultimo_acesso = now() WHERE id = $1', [usuario.id]);
        await cx.query('COMMIT');
        // a sessão anterior deste navegador (se havia) também sai do sistema central, sem travar o login
        const velhoEstado = velha?.tokens_enc ? decifrar(chave, velha.tokens_enc) : null;
        if (velhoEstado) void sairNoAuth(velhoEstado);
      } catch (e) {
        await cx.query('ROLLBACK').catch(() => {});
        throw e;
      } finally {
        cx.release();
      }
      registrarAtividade(usuario.id);
      gravarCookie(reply, id, segundos);
      reply.clearCookie(COOKIE_LEGADO, { path: '/' }); // o cookie antigo (ae_sessao) não vale mais; o novo vai primeiro
      return { ok: true, usuario };
    } catch (e) {
      await sairNoAuth(chaves);
      if (e instanceof ErroAuth) return { ok: false, motivo: e.indisponivel ? 'indisponivel' : 'negado' };
      throw e;
    }
  }

  /** Logout: o lado local primeiro (a sessão some mesmo com o sistema central fora do ar) e depois /v1/login/logout. */
  async function sair(req: FastifyRequest, reply: FastifyReply): Promise<UsuarioAdmin | null> {
    const id = idDoCookie(req);
    limparCookies(reply);
    if (!id) return null;
    const apagada = (await banco.query('DELETE FROM admin_sessoes WHERE token = $1 RETURNING usuario_id, tokens_enc', [sha256(id)])).rows[0];
    if (!apagada) return null;
    const usuario = (await banco.query(`SELECT ${COLUNAS_USUARIO} FROM admin_usuarios WHERE id = $1`, [apagada.usuario_id])).rows[0] ?? null;
    const estado = apagada.tokens_enc ? decifrar(chave, apagada.tokens_enc) : null;
    if (estado) await sairNoAuth(estado);
    return usuario;
  }

  /**
   * "Minha senha": /v1/account/password com a chave de acesso DA SESSÃO e a senha atual (o sistema central confere e revoga
   * todas as sessões da pessoa). Em caso de troca: apaga todas as sessões locais dela e o cookie; a tela leva ao login.
   * 503 (ErroAuth) se o sistema central estiver fora do ar: a senha não muda e a sessão fica.
   */
  async function trocarSenha(reply: FastifyReply, s: SessaoAdmin, atual: string, nova: string): Promise<ResultadoTroca> {
    if (!servicos) throw new ErroAuth(503, 'core_unavailable');
    try {
      await servicos.trocarSenha(s.estado.access_key, atual, nova);
    } catch (e) {
      const erro = mapearFalha(e);
      if (erro.status === 429) return 'limite';
      if (erro.indisponivel) throw new ErroAuth(503, erro.code);
      if (erro.status === 401 && erro.code === 'invalid_credentials') return 'senha_atual';
      if (erro.status === 400) return 'recusada';
      // sessão revogada/expirada no sistema central: a local cai junto
      await apagar(banco, s.hash);
      limparCookies(reply);
      return 'sessao';
    }
    await banco.query('DELETE FROM admin_sessoes WHERE usuario_id = $1', [s.usuario.id]);
    limparCookies(reply);
    return 'ok';
  }

  return {
    entrar,
    sair,
    sessao,
    trocarSenha,
    cookiePresente: (req: FastifyRequest) => idDoCookie(req) !== null,
    limparCookies,
    async usuario(req: FastifyRequest) {
      return (await sessao(req))?.usuario ?? null;
    }
  };
}

export type Autenticador = ReturnType<typeof criarAutenticador>;

async function consultarUsuario(banco: Banco, id: string, authUserId: string): Promise<UsuarioAdmin | null> {
  const r = await banco.query(`SELECT ${COLUNAS_USUARIO} FROM admin_usuarios WHERE id = $1 AND auth_user_id = $2`, [id, authUserId]);
  return (r.rows[0] as UsuarioAdmin | undefined) ?? null;
}

let padrao: Autenticador | undefined;
/** O autenticador do processo: banco do site, identidade mTLS do ambiente e chave derivada do SESSION_SECRET. */
export function autenticadorPadrao(): Autenticador {
  if (!padrao) {
    const cfg = lerConfigAuth();
    padrao = criarAutenticador({
      servicos: cfg ? criarServicosAuth(chamadorMtls(cfg)) : null,
      banco: pool,
      chave: subchaveSessao(config.sessionSecret)
    });
  }
  return padrao;
}

/** Sessões vencidas e as antigas, sem chaves cifradas (de antes do login central), que não valem mais. */
export async function limparSessoesExpiradas() {
  await consultar('DELETE FROM admin_sessoes WHERE expira_em < now() OR tokens_enc IS NULL');
}

// ------------------------------------------------------------ freio por conta
//
// O limite do @fastify/rate-limit conta por IP. Quem tem muitos IPs contorna,
// e o alvo obvio e a conta de administrador. Aqui a contagem e por e-mail (o
// sistema central tambem limita as tentativas por conta e por IP).
//
// Duas decisoes deliberadas:
//
// 1. A janela expira sozinha. Nao ha bloqueio permanente nem desbloqueio
//    manual, porque conta travada de vez transforma o freio em negacao de
//    servico contra o proprio administrador - basta o atacante errar de
//    proposito para deixar a equipe de fora.
//
// 2. A contagem usa o e-mail digitado, exista ou nao. Contar so para contas
//    reais faria o site responder diferente para e-mail existente e inventado,
//    o que devolveria a enumeracao de usuario pela porta dos fundos. Pelo mesmo
//    motivo, com a conta freada o sistema central nem e consultado: a resposta
//    depende so do que foi digitado, nunca de a conta existir.
const LIMITE_POR_CONTA = 8;
const JANELA_MINUTOS = 15;

export async function registrarTentativaFalha(email: string, ip: string) {
  await consultar('INSERT INTO tentativas_login (email, ip) VALUES (lower($1), $2)', [email.trim(), ip]);
}

export async function contaEstaFreada(email: string) {
  const linha = await consultarUm<{ total: string }>(
    `SELECT count(*) AS total FROM tentativas_login
      WHERE email = lower($1) AND criado_em > now() - ($2 || ' minutes')::interval`,
    [email.trim(), String(JANELA_MINUTOS)]
  );
  return Number(linha?.total ?? 0) >= LIMITE_POR_CONTA;
}

export async function limparTentativas(email: string) {
  await consultar('DELETE FROM tentativas_login WHERE email = lower($1)', [email.trim()]);
}
