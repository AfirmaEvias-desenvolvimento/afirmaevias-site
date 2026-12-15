// Cliente do sistema central de contas (login próprio C14): o backend do site envia e-mail e senha por mTLS com a identidade
// `institucional-api` (capacidades login.password e authorize), e a senha SÓ existe em memória durante a chamada: ErroAuth não
// carrega corpo algum, e nada aqui escreve em log. O navegador nunca fala com o sistema central.
//
// Reaproveita o transporte e a identidade que o site já usa (comercial.ts: TLS_INTERNO = só TLS 1.3 e só X25519MLKEM768, CA
// com uma ou mais CAs e conferência de emissor em pki.ts). Cada pedido sai validado pelo schema oficial do contrato
// (contracts/vendor/auth-v1) e cada resposta é validada antes de ser usada: fora do schema = 503 (fail-closed).
// Este módulo não importa config nem banco, para os testes o usarem sem DATABASE_URL.
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { isIP } from 'node:net';
import { transporteMtls, type ConfigComercial } from './comercial.js';
import { valido } from './integracao-contrato.js';
import { conferirIdentidade } from './pki.js';

export const APP_CODE = 'institucional';

const TEMPO_LOGIN_MS = 10_000; // a verificação de senha é deliberadamente lenta (C14)
const TEMPO_AUTORIZAR_MS = 2_000; // C03

/**
 * Falha do sistema central já classificada. `status` >= 500 = indisponível (rede, 5xx, resposta fora do contrato); 4xx = o
 * sistema central recusou (credenciais, sessão, acesso ao app). A mensagem é fixa: nunca carrega corpo, senha ou chave.
 */
export class ErroAuth extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string
  ) {
    super(status >= 500 ? 'Serviço central indisponível.' : 'Operação não permitida.');
    this.name = 'ErroAuth';
  }
  get indisponivel() {
    return this.status >= 500;
  }
}

/** Converte qualquer falha em ErroAuth. Fail-closed: o que não for um 4xx conhecido vira 503 `core_unavailable`. */
export function mapearFalha(e: unknown): ErroAuth {
  return e instanceof ErroAuth ? e : new ErroAuth(503, 'core_unavailable');
}

export type Autenticado = {
  status: 'authenticated';
  email: string;
  auth_user_id: string;
  auth_time: string;
  amr: string[];
  access_key: string;
  access_expires_at: string;
  refresh_key: string;
  session_expires_at: string;
};
export type Renovado = Pick<Autenticado, 'access_key' | 'access_expires_at' | 'refresh_key' | 'session_expires_at'>;
export type Autorizacao = { allowed: true; subject: { auth_user_id: string; session_id: string; auth_time: string; amr: string[] }; app_code: string; request_id: string; access_version: number };

/** As chamadas do login central; os testes injetam um servidor falso por `Chamar` (mesmo contrato) ou trocam o objeto inteiro. */
export interface ServicosAuth {
  senha(email: string, senha: string, ip: string): Promise<Autenticado>;
  autorizar(accessKey: string): Promise<Autorizacao>;
  renovar(refreshKey: string): Promise<Renovado>;
  sair(chaves: { access_key?: string; refresh_key?: string }): Promise<void>;
  /** troca com a sessão aberta: a chave de acesso é sempre a da sessão do servidor (nunca uma vinda do navegador) */
  trocarSenha(accessKey: string, senhaAtual: string, senhaNova: string): Promise<void>;
}

export type RespostaChamada = { status: number | null; corpo?: any };
/** Um POST ao sistema central. Nunca lança: falha de rede/timeout vira { status: null } (como o transporte do comercial.ts). */
export type Chamar = (caminho: string, corpo: Record<string, unknown>, tempoMs: number) => Promise<RespostaChamada>;

/** Cliente mTLS real: o mesmo transporte da conexão 1 (comercial.ts), sobre a configuração de lerConfigAuth. */
export function chamadorMtls(cfg: ConfigComercial): Chamar {
  return (caminho, corpo, tempoMs) => transporteMtls(cfg, tempoMs)('POST', caminho, corpo);
}

async function chamar<T>(c: Chamar, caminho: string, pedido: string, resposta: string, corpo: Record<string, unknown>, tempoMs: number): Promise<T> {
  const enviado = { app_code: APP_CODE, request_id: randomUUID(), ...corpo };
  // pedido nosso fora do contrato (campo vazio, tamanho): erro nosso, sem eco do conteúdo
  if (!valido(pedido, enviado)) throw new ErroAuth(400, 'invalid_request');
  const r = await c(caminho, enviado, tempoMs);
  if (r.status === null || r.status >= 500) throw new ErroAuth(503, 'core_unavailable');
  if (r.status >= 200 && r.status < 300) {
    if (!valido(resposta, r.corpo)) throw new ErroAuth(503, 'dependency_contract_mismatch');
    return r.corpo as T;
  }
  // 4xx: o código vem do schema `Error`; corpo fora do schema (proxy, página de erro) é contrato incompatível
  if (!valido('Error', r.corpo)) throw new ErroAuth(503, 'dependency_contract_mismatch');
  throw new ErroAuth(r.status, r.corpo.code);
}

/** Serviços sobre um `Chamar` (o real é chamadorMtls; os testes passam um servidor falso no mesmo contrato). */
export function criarServicosAuth(c: Chamar): ServicosAuth {
  return {
    async senha(email, senha, ip) {
      const r = await chamar<Autenticado | { status: 'mfa_required' }>(c, '/v1/login/password', 'LoginPasswordRequest', 'LoginResponse', { email, password: senha, client_ip: ip }, TEMPO_LOGIN_MS);
      // Sem dois fatores no ecossistema (decisão do dono): qualquer outro estado é contrato incompatível, nunca login.
      if (r.status !== 'authenticated') throw new ErroAuth(503, 'dependency_contract_mismatch');
      return r;
    },
    async autorizar(accessKey) {
      const requestId = randomUUID();
      // C03/C04: o sistema central decide a cada requisição humana; não há cache positivo.
      const a = await chamar<Autorizacao>(c, '/v1/authorize', 'AuthorizeRequest', 'AuthorizeResponse', { subject_token: accessKey, request_id: requestId }, TEMPO_AUTORIZAR_MS);
      if (a.allowed !== true || a.app_code !== APP_CODE || a.request_id !== requestId) throw new ErroAuth(503, 'dependency_contract_mismatch');
      return a;
    },
    renovar: (refreshKey) => chamar<Renovado>(c, '/v1/login/refresh', 'LoginRefreshRequest', 'LoginRefreshResponse', { refresh_key: refreshKey }, TEMPO_LOGIN_MS),
    async sair(chaves) {
      await chamar(c, '/v1/login/logout', 'LoginLogoutRequest', 'LoginLogoutResponse', { ...chaves, scope: 'app' }, TEMPO_AUTORIZAR_MS);
    },
    async trocarSenha(accessKey, senhaAtual, senhaNova) {
      await chamar(c, '/v1/account/password', 'AccountPasswordRequest', 'AccountPasswordResponse', { access_key: accessKey, current_password: senhaAtual, new_password: senhaNova }, TEMPO_LOGIN_MS);
    }
  };
}

/** IP do cliente no formato do contrato (ipv4/ipv6, sem zona). Valor ilegível usa 0.0.0.0: o limite do sistema central o agrupa. */
export function ipParaAuth(ip: string | undefined): string {
  const limpo = String(ip ?? '').replace(/%.*$/, '');
  return isIP(limpo) ? limpo : '0.0.0.0';
}

const httpsSemExtras = (valor: string, nome: string) => {
  const url = new URL(valor);
  if (url.protocol !== 'https:' || url.username || url.password || url.hash || url.search) throw new Error(`${nome} exige https sem credenciais, query nem fragmento`);
  return url;
};

/**
 * Lê a configuração do ambiente: URL do sistema central em AUTH_INTERNAL_URL (reserva: INTEGRACAO_AUTH_URL, a do feed), CA em
 * INTEGRACAO_MTLS_CA (reserva: COMERCIAL_MTLS_CA) e a identidade `institucional-api` em INTEGRACAO_CLIENT_CERT/KEY (reserva:
 * COMERCIAL_MTLS_CERT/KEY). Devolve null (com o motivo no aviso, sem conteúdo de arquivo) quando falta algo ou está inválido:
 * o site segue no ar e o login do painel responde 503, sem login alternativo. Nunca lança.
 */
export function lerConfigAuth(env: NodeJS.ProcessEnv = process.env, aviso: (m: string) => void = console.warn): ConfigComercial | null {
  try {
    const nomeUrl = env.AUTH_INTERNAL_URL?.trim() ? 'AUTH_INTERNAL_URL' : 'INTEGRACAO_AUTH_URL';
    const bruto = env[nomeUrl]?.trim();
    if (!bruto) throw new Error('AUTH_INTERNAL_URL ausente');
    const url = httpsSemExtras(bruto, nomeUrl);
    const escolher = (principal: string, reserva: string) => (env[principal]?.trim() ? principal : reserva);
    const nomes = {
      ca: escolher('INTEGRACAO_MTLS_CA', 'COMERCIAL_MTLS_CA'),
      cert: escolher('INTEGRACAO_CLIENT_CERT', 'COMERCIAL_MTLS_CERT'),
      key: escolher('INTEGRACAO_CLIENT_KEY', 'COMERCIAL_MTLS_KEY')
    };
    const arquivo = (nome: string) => {
      const caminho = env[nome]?.trim();
      if (!caminho) throw new Error(`${nome} ausente`);
      return readFileSync(caminho);
    };
    const material = { ca: arquivo(nomes.ca), cert: arquivo(nomes.cert), key: arquivo(nomes.key) };
    // C24: a CA pode trazer mais de um certificado (RSA antiga + ML-DSA-65 nova); nenhuma conferência fixa o algoritmo
    conferirIdentidade(material, nomes);
    return { url, ...material };
  } catch (falha) {
    aviso(`login do painel desligado (sem login alternativo): ${falha instanceof Error ? falha.message : 'configuração inválida'}`);
    return null;
  }
}
