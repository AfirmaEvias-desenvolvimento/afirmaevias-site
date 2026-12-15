// SÓ PARA OS TESTES (nenhum arquivo de produção o importa: um teste confere isso). Um sistema central de contas FALSO no nível
// do transporte (`Chamar`), com o mesmo contrato do AUTH real: cada resposta sai com o formato do schema oficial (o cliente do
// site a valida do mesmo jeito que valida a do AUTH), e os erros têm o corpo `Error` do contrato. Serve tanto direto (`chamar`)
// quanto atrás de um servidor mTLS de verdade (auth-cliente.test.ts).
import { randomBytes, randomUUID } from 'node:crypto';
import type { RespostaChamada } from './auth-cliente.js';

export type ContaFalsa = { id: string; senha: string; acesso: boolean; bloqueada?: boolean };

const erro = (status: number, code: string, categoria = 'permission'): RespostaChamada => ({
  status,
  corpo: { error: 'Operação não permitida.', code, errorCategory: categoria, request_id: randomUUID(), retryable: status >= 500 }
});

export function criarAuthFalso() {
  const f = {
    /** rede fora do ar (o transporte devolve status null) */
    fora: false,
    /** só estas rotas ficam fora do ar (o resto responde) */
    foraEm: new Set<string>(),
    /** o sistema central responde 5xx */
    erro5xx: false,
    /** o login responde `mfa_required` (o ecossistema não usa dois fatores) */
    mfa: false,
    /** o limite de tentativas responde 429 no login e na troca de senha */
    limite: false,
    /** vida das chaves de acesso e da sessão (ms) a partir do login/renovação */
    duracaoAcesso: 5 * 60_000,
    duracaoSessao: 24 * 3600_000,
    contas: new Map<string, ContaFalsa>(),
    chamadas: [] as { caminho: string; corpo: any }[],
    acessos: new Map<string, string>(),
    renovacoes: new Map<string, string>(),
    ultimoLogin: null as null | { access_key: string; refresh_key: string }
  };
  const chave = (p: string) => `${p}-${randomBytes(18).toString('hex')}`;
  const emitir = (id: string) => {
    const access_key = chave('acesso');
    const refresh_key = chave('renova');
    f.acessos.set(access_key, id);
    f.renovacoes.set(refresh_key, id);
    return {
      access_key,
      access_expires_at: new Date(Date.now() + f.duracaoAcesso).toISOString(),
      refresh_key,
      session_expires_at: new Date(Date.now() + f.duracaoSessao).toISOString()
    };
  };
  const dono = (id: string) => [...f.contas.entries()].find(([, c]) => c.id === id);
  const revogarTodas = (id: string) => {
    for (const [k, v] of [...f.acessos]) if (v === id) f.acessos.delete(k);
    for (const [k, v] of [...f.renovacoes]) if (v === id) f.renovacoes.delete(k);
  };

  const chamar = async (caminho: string, corpo: Record<string, any>, _tempoMs?: number): Promise<RespostaChamada> => {
    f.chamadas.push({ caminho, corpo });
    if (f.fora || f.foraEm.has(caminho)) return { status: null };
    if (f.erro5xx) return { status: 503, corpo: { error: 'x' } };
    if (corpo.app_code !== 'institucional') return erro(403, 'scope_denied');
    switch (caminho) {
      case '/v1/login/password': {
        if (f.limite) return erro(429, 'rate_limited');
        const email = String(corpo.email);
        const conta = f.contas.get(email);
        if (!conta || conta.senha !== corpo.password) return erro(401, 'invalid_credentials');
        // C14: só depois da senha correta vem a recusa por falta de acesso ao app
        if (!conta.acesso) return erro(403, 'app_not_allowed');
        if (f.mfa) return { status: 200, corpo: { status: 'mfa_required', pending_id: 'P'.repeat(43) } };
        const chaves = emitir(conta.id);
        f.ultimoLogin = { access_key: chaves.access_key, refresh_key: chaves.refresh_key };
        return { status: 200, corpo: { status: 'authenticated', email, auth_user_id: conta.id, auth_time: new Date().toISOString(), amr: ['pwd'], ...chaves } };
      }
      case '/v1/authorize': {
        const id = f.acessos.get(corpo.subject_token);
        if (!id) return erro(401, 'session_revoked');
        const par = dono(id);
        if (!par || !par[1].acesso) return erro(403, 'app_not_allowed');
        if (par[1].bloqueada) return erro(403, 'person_blocked');
        return {
          status: 200,
          corpo: { allowed: true, subject: { auth_user_id: id, session_id: 'sessao-falsa', auth_time: new Date().toISOString(), amr: ['pwd'] }, app_code: corpo.app_code, request_id: corpo.request_id, access_version: 1 }
        };
      }
      case '/v1/login/refresh': {
        const id = f.renovacoes.get(corpo.refresh_key);
        if (!id) return erro(401, 'session_expired');
        f.renovacoes.delete(corpo.refresh_key); // rotativo: a chave usada não vale mais
        return { status: 200, corpo: emitir(id) };
      }
      case '/v1/login/logout':
        f.acessos.delete(corpo.access_key);
        f.renovacoes.delete(corpo.refresh_key);
        return { status: 200, corpo: { status: 'logged_out' } };
      case '/v1/account/password': {
        if (f.limite) return erro(429, 'rate_limited');
        // troca com a sessão aberta: chave de acesso da sessão + senha atual; ticket e código não são usados pelo painel
        if (!('access_key' in corpo) || 'password_ticket' in corpo) return erro(400, 'invalid_request', 'schema');
        const id = f.acessos.get(corpo.access_key);
        if (!id) return erro(401, 'session_revoked');
        const par = dono(id)!;
        if (par[1].senha !== corpo.current_password) return erro(401, 'invalid_credentials');
        if (corpo.new_password === 'fraca-demais') return erro(400, 'invalid_request', 'schema');
        par[1].senha = corpo.new_password;
        revogarTodas(id); // o AUTH revoga todas as sessões da pessoa, em todos os sistemas
        return { status: 200, corpo: { status: 'changed' } };
      }
    }
    return erro(404, 'scope_denied');
  };

  return {
    f,
    chamar,
    conta(email: string, conta: Omit<ContaFalsa, 'id'> & { id?: string }) {
      const c = { id: randomUUID(), ...conta };
      f.contas.set(email, c);
      return c;
    },
    /** a pessoa trocou a senha em OUTRO sistema: o AUTH revoga todas as sessões dela */
    trocarSenhaFora(email: string, nova: string) {
      const c = f.contas.get(email)!;
      c.senha = nova;
      revogarTodas(c.id);
    },
    contagem: (caminho: string) => f.chamadas.filter((c) => c.caminho === caminho).length,
    limpar() {
      f.chamadas = [];
    }
  };
}

export type AuthFalso = ReturnType<typeof criarAuthFalso>;
