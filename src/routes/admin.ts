import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { consultar, consultarUm, contar } from '../db.js';
import {
  autenticadorPadrao,
  contaEstaFreada,
  limparTentativas,
  registrarTentativaFalha,
  type Autenticador,
  type SessaoAdmin,
  type UsuarioAdmin
} from '../auth.js';
import { ErroAuth } from '../auth-cliente.js';
import { registrarAuditoria } from '../audit.js';
import { configComercial } from '../comercial-fila.js';
import { transporteMtls } from '../comercial.js';
import { concluirPendencia, contarPendenciasAbertas, excluirContatoPeloPainel, listarPendencias } from '../eliminacao-comercial.js';
import { cabecalhoAnexo, emailValido, limpar, paraCsv } from '../utils.js';
import { emailDeLogin } from '../login-identificador.js';
import { ipDe } from '../ip-cliente.js';

declare module 'fastify' {
  interface FastifyRequest {
    usuario?: UsuarioAdmin | null;
    /** sessão reconhecida (as chaves do sistema central ficam no servidor; só a "Minha senha" as usa) */
    sessaoAdmin?: SessaoAdmin;
  }
}

const ERRO_ENTRADA = 'E-mail ou senha não conferem.';
const ERRO_INDISPONIVEL = 'Não foi possível entrar agora. Tente de novo em instantes.';
const ERRO_LIMITE = 'Muitas tentativas em pouco tempo. Aguarde alguns minutos e tente de novo.';
const AVISO_PERFIL_CRIADO = 'Perfil criado. O acesso ao painel é liberado pelo RH, na aba de sistemas da pessoa.';

/**
 * Proteção contra requisição forjada de outro site (CSRF) nos formulários do painel: o cookie é SameSite=Lax, e mesmo assim
 * toda requisição que altera algo precisa vir da própria origem. O navegador informa a origem em Sec-Fetch-Site (a regra que
 * a eliminação do Comercial já usava); sem esse cabeçalho (navegador antigo), vale o Origin comparado ao host atendido.
 * Sem nenhum dos dois (ferramenta de linha de comando), segue: um navegador sempre manda um deles.
 */
export function origemPermitida(cabecalhos: Record<string, string | string[] | undefined>, host: string): boolean {
  const fetchSite = cabecalhos['sec-fetch-site'];
  if (typeof fetchSite === 'string' && fetchSite) return fetchSite === 'same-origin' || fetchSite === 'none';
  const origem = cabecalhos['origin'];
  if (typeof origem !== 'string' || !origem) return true;
  try {
    const semPadrao = (h: string) => h.toLowerCase().replace(/:(80|443)$/, '');
    return semPadrao(new URL(origem).host) === semPadrao(host);
  } catch {
    return false;
  }
}

const TAMANHO_PAGINA = 25;

/**
 * Papéis do painel e quem vê o quê (17/12/2026: separar quem vê relatos de integridade de quem vê contatos).
 *  - editor: contatos, currículos, LGPD, consentimentos e eliminações; NUNCA relatos.
 *  - integridade (comitê): só relatos de integridade (e a própria conta em Usuários).
 *  - admin: tudo o que o editor vê; relatos SÓ enquanto não existir nenhum perfil "integridade" ativo (para os relatos não
 *    ficarem sem ninguém até o comitê ser cadastrado). Cadastrado o comitê, os relatos passam a ser só dele.
 */
export const PAPEIS = ['editor', 'admin', 'integridade'] as const;
export function acessosDoPainel(papel: string, haComiteAtivo: boolean) {
  return {
    verDados: papel === 'admin' || papel === 'editor',
    verRelatos: papel === 'integridade' || (papel === 'admin' && !haComiteAtivo)
  };
}
const SEM_ACESSO = 'Seu papel no painel não dá acesso a estes registros.';
const podeColecao = (usuario: UsuarioAdmin | null | undefined, chave: string) =>
  chave === 'relatos' ? !!usuario?.verRelatos : !!usuario?.verDados;

// Cada coleção do admin descrita uma vez. As telas de lista, detalhe e CSV
// são geradas a partir daqui — não existe rota escrita à mão por tabela.
type Colecao = {
  chave: string;
  rotulo: string;
  tabela: string;
  singular: string;
  colunasLista: { campo: string; rotulo: string; tipo?: 'data' | 'status' | 'texto' }[];
  camposBusca: string[];
  camposDetalhe: { campo: string; rotulo: string; tipo?: 'data' | 'texto' | 'longo' | 'bool' }[];
  colunasCsv: string[];
  status: string[];
  temArquivo?: boolean;
};

export const colecoes: Record<string, Colecao> = {
  contatos: {
    chave: 'contatos',
    rotulo: 'Contatos comerciais',
    singular: 'contato',
    tabela: 'contatos',
    colunasLista: [
      { campo: 'criado_em', rotulo: 'Recebido', tipo: 'data' },
      { campo: 'nome', rotulo: 'Nome' },
      { campo: 'email', rotulo: 'E-mail' },
      { campo: 'empresa', rotulo: 'Empresa' },
      { campo: 'origem', rotulo: 'Origem' },
      { campo: 'status', rotulo: 'Status', tipo: 'status' }
    ],
    camposBusca: ['nome', 'sobrenome', 'email', 'empresa', 'mensagem'],
    camposDetalhe: [
      { campo: 'nome', rotulo: 'Nome' },
      { campo: 'sobrenome', rotulo: 'Sobrenome' },
      { campo: 'email', rotulo: 'E-mail' },
      { campo: 'telefone', rotulo: 'Telefone' },
      { campo: 'empresa', rotulo: 'Empresa' },
      { campo: 'cnpj', rotulo: 'CNPJ' },
      { campo: 'assunto', rotulo: 'Assunto' },
      { campo: 'mensagem', rotulo: 'Mensagem', tipo: 'longo' },
      { campo: 'origem', rotulo: 'Página de origem' },
      { campo: 'consentimento', rotulo: 'Aceitou a política', tipo: 'bool' },
      { campo: 'ip', rotulo: 'IP' },
      { campo: 'user_agent', rotulo: 'Navegador' },
      { campo: 'criado_em', rotulo: 'Recebido em', tipo: 'data' }
    ],
    colunasCsv: ['criado_em', 'nome', 'sobrenome', 'email', 'telefone', 'empresa', 'assunto', 'mensagem', 'origem', 'status'],
    status: ['novo', 'em atendimento', 'respondido', 'arquivado']
  },
  candidaturas: {
    chave: 'candidaturas',
    rotulo: 'Currículos',
    singular: 'currículo',
    tabela: 'candidaturas',
    temArquivo: true,
    colunasLista: [
      { campo: 'criado_em', rotulo: 'Recebido', tipo: 'data' },
      { campo: 'nome', rotulo: 'Nome' },
      { campo: 'email', rotulo: 'E-mail' },
      { campo: 'area', rotulo: 'Área' },
      { campo: 'arquivo_nome', rotulo: 'Arquivo' },
      { campo: 'status', rotulo: 'Status', tipo: 'status' }
    ],
    camposBusca: ['nome', 'sobrenome', 'email', 'area', 'mensagem'],
    camposDetalhe: [
      { campo: 'nome', rotulo: 'Nome' },
      { campo: 'sobrenome', rotulo: 'Sobrenome' },
      { campo: 'email', rotulo: 'E-mail' },
      { campo: 'telefone', rotulo: 'Telefone' },
      { campo: 'area', rotulo: 'Área de interesse' },
      { campo: 'mensagem', rotulo: 'Mensagem', tipo: 'longo' },
      { campo: 'arquivo_nome', rotulo: 'Currículo' },
      { campo: 'arquivo_bytes', rotulo: 'Tamanho (bytes)' },
      { campo: 'consentimento', rotulo: 'Aceitou a política', tipo: 'bool' },
      { campo: 'criado_em', rotulo: 'Recebido em', tipo: 'data' }
    ],
    colunasCsv: ['criado_em', 'nome', 'sobrenome', 'email', 'telefone', 'area', 'arquivo_nome', 'status'],
    status: ['novo', 'em análise', 'entrevista', 'banco de talentos', 'descartado']
  },
  relatos: {
    chave: 'relatos',
    rotulo: 'Relatos de integridade',
    singular: 'relato',
    tabela: 'relatos_integridade',
    colunasLista: [
      { campo: 'criado_em', rotulo: 'Recebido', tipo: 'data' },
      { campo: 'protocolo', rotulo: 'Protocolo' },
      { campo: 'titulo', rotulo: 'Título' },
      { campo: 'categoria', rotulo: 'Categoria' },
      { campo: 'status', rotulo: 'Status', tipo: 'status' }
    ],
    camposBusca: ['protocolo', 'titulo', 'relato', 'categoria'],
    camposDetalhe: [
      { campo: 'protocolo', rotulo: 'Protocolo' },
      { campo: 'titulo', rotulo: 'Título' },
      { campo: 'categoria', rotulo: 'Categoria' },
      { campo: 'relato', rotulo: 'Relato', tipo: 'longo' },
      { campo: 'anonimo', rotulo: 'Anônimo', tipo: 'bool' },
      { campo: 'nome', rotulo: 'Nome do relator' },
      { campo: 'email', rotulo: 'E-mail do relator' },
      { campo: 'criado_em', rotulo: 'Recebido em', tipo: 'data' }
    ],
    colunasCsv: ['criado_em', 'protocolo', 'titulo', 'categoria', 'anonimo', 'status'],
    status: ['recebido', 'em apuração', 'procedente', 'improcedente', 'encerrado']
  },
  lgpd: {
    chave: 'lgpd',
    rotulo: 'Solicitações LGPD',
    singular: 'solicitação',
    tabela: 'solicitacoes_lgpd',
    colunasLista: [
      { campo: 'criado_em', rotulo: 'Recebida', tipo: 'data' },
      { campo: 'protocolo', rotulo: 'Protocolo' },
      { campo: 'tipo', rotulo: 'Pedido' },
      { campo: 'nome', rotulo: 'Titular' },
      { campo: 'prazo_em', rotulo: 'Prazo', tipo: 'data' },
      { campo: 'status', rotulo: 'Status', tipo: 'status' }
    ],
    camposBusca: ['protocolo', 'nome', 'email', 'detalhes'],
    camposDetalhe: [
      { campo: 'protocolo', rotulo: 'Protocolo' },
      { campo: 'tipo', rotulo: 'Tipo de pedido' },
      { campo: 'nome', rotulo: 'Titular' },
      { campo: 'email', rotulo: 'E-mail' },
      { campo: 'documento', rotulo: 'Documento' },
      { campo: 'detalhes', rotulo: 'Detalhes', tipo: 'longo' },
      { campo: 'criado_em', rotulo: 'Recebida em', tipo: 'data' },
      { campo: 'prazo_em', rotulo: 'Prazo legal', tipo: 'data' },
      { campo: 'respondida_em', rotulo: 'Respondida em', tipo: 'data' },
      { campo: 'ip', rotulo: 'IP' }
    ],
    colunasCsv: ['criado_em', 'protocolo', 'tipo', 'nome', 'email', 'status', 'prazo_em', 'respondida_em'],
    status: ['recebida', 'em análise', 'atendida', 'recusada']
  },
  consentimentos: {
    chave: 'consentimentos',
    rotulo: 'Consentimentos de cookies',
    singular: 'consentimento',
    tabela: 'consentimentos_cookies',
    colunasLista: [
      { campo: 'criado_em', rotulo: 'Registrado', tipo: 'data' },
      { campo: 'visitante_id', rotulo: 'Visitante' },
      { campo: 'analiticos', rotulo: 'Analíticos' },
      { campo: 'marketing', rotulo: 'Marketing' },
      { campo: 'versao_politica', rotulo: 'Versão' }
    ],
    camposBusca: ['visitante_id', 'versao_politica'],
    camposDetalhe: [
      { campo: 'visitante_id', rotulo: 'ID do visitante' },
      { campo: 'necessarios', rotulo: 'Necessários', tipo: 'bool' },
      { campo: 'analiticos', rotulo: 'Analíticos', tipo: 'bool' },
      { campo: 'marketing', rotulo: 'Marketing', tipo: 'bool' },
      { campo: 'versao_politica', rotulo: 'Versão da política' },
      { campo: 'ip_hash', rotulo: 'Hash do IP' },
      { campo: 'user_agent', rotulo: 'Navegador' },
      { campo: 'criado_em', rotulo: 'Registrado em', tipo: 'data' }
    ],
    colunasCsv: ['criado_em', 'visitante_id', 'necessarios', 'analiticos', 'marketing', 'versao_politica'],
    status: []
  }
};

// As consultas do painel interpolam nome de tabela e de coluna direto na SQL,
// porque parametro do Postgres so vale para valor, nao para identificador. Hoje
// tudo vem deste mapa e nada do visitante - os valores de busca, status e
// resposta passam por $1, $2 e assim por diante. O risco e futuro: uma coluna
// nova escrita errada, ou algum dia montada a partir de entrada externa. Esta
// checagem roda uma vez, ao subir, e derruba o processo em vez de deixar a
// consulta quebrada chegar em producao.
function conferirIdentificadores() {
  const valido = /^[a-z_][a-z0-9_]*$/;
  const problemas: string[] = [];
  const checar = (valor: string, onde: string) => {
    if (!valido.test(valor)) problemas.push(`${onde}: ${JSON.stringify(valor)}`);
  };

  for (const [chave, colecao] of Object.entries(colecoes)) {
    checar(colecao.tabela, `${chave}.tabela`);
    colecao.camposBusca.forEach((c) => checar(c, `${chave}.camposBusca`));
    colecao.colunasCsv.forEach((c) => checar(c, `${chave}.colunasCsv`));
    colecao.colunasLista.forEach((c) => checar(c.campo, `${chave}.colunasLista`));
    colecao.camposDetalhe.forEach((c) => checar(c.campo, `${chave}.camposDetalhe`));
  }

  if (problemas.length > 0) {
    throw new Error(`Identificador de SQL invalido em colecoes -> ${problemas.join('; ')}`);
  }
}

conferirIdentificadores();

// A tela de detalhe fazia SELECT * e depois apagava arquivo_dados do objeto.
// Apagar em JS nao evita nada: o curriculo inteiro, ate 5 MB, ja veio do
// Postgres para a memoria antes disso. Aqui a coluna binaria sai da propria
// consulta. A lista vem do catalogo do banco, entao vale para qualquer coluna
// binaria que venha a existir, sem precisar manter relacao a mao.
const colunasEmCache = new Map<string, string>();

async function colunasSemBinario(tabela: string) {
  const pronta = colunasEmCache.get(tabela);
  if (pronta) return pronta;

  const linhas = await consultar<{ column_name: string }>(
    `SELECT column_name FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = $1 AND data_type <> 'bytea'
      ORDER BY ordinal_position`,
    [tabela]
  );
  const nomes = linhas.map((l) => l.column_name);
  // os nomes vem do catalogo, mas seguem a mesma regra dos demais
  // identificadores interpolados: se algum destoar, e melhor falhar aqui
  if (nomes.length === 0 || nomes.some((n) => !/^[a-z_][a-z0-9_]*$/.test(n))) {
    throw new Error(`Colunas inesperadas em ${tabela}`);
  }
  const lista = nomes.join(', ');
  colunasEmCache.set(tabela, lista);
  return lista;
}

export type OpcoesAdmin = { autenticador?: Autenticador };

export async function rotasAdmin(app: FastifyInstance, opcoes: OpcoesAdmin = {}) {
  const auth = opcoes.autenticador ?? autenticadorPadrao();

  // Toda requisição que altera algo vem da própria origem (ver origemPermitida): vale para o login e para o resto do painel.
  app.addHook('onRequest', async (request, reply) => {
    if (request.method === 'GET' || request.method === 'HEAD' || request.method === 'OPTIONS') return;
    if (!origemPermitida(request.headers, request.host)) return reply.code(403).send('Origem da requisição inválida.');
  });

  // Sistema central fora do ar (ou sem configuração): 503 e acesso negado; nunca um login alternativo.
  const indisponivel = (reply: FastifyReply, erro = ERRO_INDISPONIVEL) =>
    reply.code(503).header('retry-after', '30').view('admin/login', { titulo: 'Entrar', erro, aviso: null, email: '', usuario: null });

  async function exigirLogin(request: FastifyRequest, reply: FastifyReply) {
    let sessao: SessaoAdmin | null;
    try {
      sessao = await auth.sessao(request);
    } catch (e) {
      if (e instanceof ErroAuth) return indisponivel(reply);
      throw e;
    }
    if (!sessao) {
      // cookie que não vale mais (sessão apagada, senha trocada, acesso retirado): sai do navegador junto
      if (auth.cookiePresente(request)) auth.limparCookies(reply);
      return reply.redirect(`/admin/login?destino=${encodeURIComponent(request.url)}`);
    }
    const comite = await consultarUm(`SELECT 1 AS ok FROM admin_usuarios WHERE papel = 'integridade' AND ativo LIMIT 1`);
    request.usuario = { ...sessao.usuario, ...acessosDoPainel(sessao.usuario.papel, !!comite) };
    request.sessaoAdmin = sessao;
  }

  // ------------------------------------------------------------------ login
  app.get('/login', async (request, reply) => {
    let usuario: UsuarioAdmin | null = null;
    try {
      usuario = await auth.usuario(request);
    } catch (e) {
      // com o sistema central fora do ar a tela de entrada abre do mesmo jeito (o envio responde 503)
      if (!(e instanceof ErroAuth)) throw e;
    }
    if (usuario) return reply.redirect('/admin');
    const aviso = limpar((request.query as any)?.aviso, 120) || null;
    return reply.view('admin/login', { titulo: 'Entrar', erro: null, aviso, email: '', usuario: null });
  });

  app.post(
    '/login',
    { config: { rateLimit: { max: 10, timeWindow: '15 minutes' } } },
    async (request, reply) => {
      const corpo = (request.body ?? {}) as Record<string, string>;
      const digitado = limpar(corpo.email, 200);
      // C23: "gustavo.rocha" vale como gustavo.rocha@afirmaevias.com.br; o freio e a auditoria contam os dois jeitos juntos
      const email = emailDeLogin(digitado);
      const senha = String(corpo.senha ?? '');
      const tela = (status: number, erro: string) =>
        reply.code(status).view('admin/login', { titulo: 'Entrar', erro, aviso: null, email: digitado, usuario: null });

      // Conta freada: o sistema central nem é consultado (não gasta o limite dele nem entrega diferença de tempo entre contas
      // que existem e que não existem: a decisão depende só do que foi digitado).
      const freada = await contaEstaFreada(email);
      const resultado = freada ? ({ ok: false, motivo: 'negado' } as const) : await auth.entrar(request, reply, email, senha);

      if (resultado.ok) {
        await limparTentativas(email);
        await registrarAuditoria({ usuario: resultado.usuario, acao: 'login.ok', ip: ipDe(request) });
        const destino = limpar((request.query as any)?.destino, 200);
        return reply.redirect(destino.startsWith('/admin') ? destino : '/admin');
      }
      if (resultado.motivo === 'indisponivel') {
        request.log.warn({ evento: 'login_painel_indisponivel' });
        reply.header('retry-after', '30');
        return tela(503, ERRO_INDISPONIVEL);
      }
      if (resultado.motivo === 'limite') return tela(429, ERRO_LIMITE);

      // Enquanto freada nao registramos nova tentativa. Se registrasse, um
      // ataque continuo empurraria a janela para sempre e o administrador
      // legitimo nunca mais entraria - o freio viraria o proprio ataque.
      if (!freada) await registrarTentativaFalha(email, ipDe(request));
      await registrarAuditoria({
        acao: freada ? 'login.freado' : 'login.falhou',
        detalhes: { email },
        ip: ipDe(request)
      });
      // Mensagem identica para freada, senha errada, e-mail inexistente, conta sem acesso ao painel, perfil inativo ou
      // inexistente: dizer qualquer coisa a mais confirmaria que a conta existe.
      return tela(401, ERRO_ENTRADA);
    }
  );

  app.post('/sair', async (request, reply) => {
    // sem passar pelo sistema central: sair tem de funcionar mesmo com ele fora do ar (o lado local sai primeiro)
    const usuario = await auth.sair(request, reply);
    if (usuario) await registrarAuditoria({ usuario, acao: 'logout', ip: ipDe(request) });
    return reply.redirect('/admin/login');
  });

  // ------------------------------------------------------------- dashboard
  app.get('/', { preHandler: exigirLogin }, async (request, reply) => {
    // o comitê de integridade não vê contatos nem currículos: a página inicial dele é a lista de relatos
    if (!request.usuario?.verDados) return reply.redirect(request.usuario?.verRelatos ? '/admin/dados/relatos' : '/admin/usuarios');
    const [contatosNovos, contatosTotal, curriculosNovos, curriculosTotal, relatosAbertos, lgpdAbertas, lgpdVencendo, consentimentos, eliminacoesComercial] =
      await Promise.all([
        contar(`SELECT count(*) AS total FROM contatos WHERE status = 'novo'`),
        contar(`SELECT count(*) AS total FROM contatos`),
        contar(`SELECT count(*) AS total FROM candidaturas WHERE status = 'novo'`),
        contar(`SELECT count(*) AS total FROM candidaturas`),
        contar(`SELECT count(*) AS total FROM relatos_integridade WHERE status IN ('recebido','em apuração')`),
        contar(`SELECT count(*) AS total FROM solicitacoes_lgpd WHERE status IN ('recebida','em análise')`),
        contar(
          `SELECT count(*) AS total FROM solicitacoes_lgpd WHERE status IN ('recebida','em análise') AND prazo_em < now() + INTERVAL '5 days'`
        ),
        contar(`SELECT count(*) AS total FROM consentimentos_cookies`),
        contarPendenciasAbertas()
      ]);

    const ultimosContatos = await consultar(
      'SELECT id, nome, email, empresa, status, criado_em FROM contatos ORDER BY criado_em DESC LIMIT 6'
    );
    const ultimasLgpd = await consultar(
      'SELECT id, protocolo, tipo, nome, status, prazo_em FROM solicitacoes_lgpd ORDER BY criado_em DESC LIMIT 6'
    );
    const serie = await consultar(
      `SELECT to_char(dia, 'DD/MM') AS rotulo, coalesce(c.total, 0) AS total
         FROM generate_series(current_date - INTERVAL '13 days', current_date, INTERVAL '1 day') AS dia
         LEFT JOIN (
           SELECT date_trunc('day', criado_em) AS d, count(*) AS total
             FROM contatos WHERE criado_em > now() - INTERVAL '14 days'
            GROUP BY 1
         ) c ON c.d = dia
        ORDER BY dia`
    );

    return reply.view('admin/dashboard', {
      titulo: 'Visão geral',
      usuario: request.usuario,
      rotaAtual: '/admin',
      metricas: {
        contatosNovos,
        contatosTotal,
        curriculosNovos,
        curriculosTotal,
        relatosAbertos,
        lgpdAbertas,
        lgpdVencendo,
        consentimentos,
        eliminacoesComercial
      },
      ultimosContatos,
      ultimasLgpd,
      serie
    });
  });

  // ------------------------------------------------------ lista da coleção
  app.get('/dados/:colecao', { preHandler: exigirLogin }, async (request, reply) => {
    const chave = (request.params as any).colecao;
    const colecao = colecoes[chave];
    if (!colecao) return reply.callNotFound();
    if (!podeColecao(request.usuario, chave)) return reply.code(403).send(SEM_ACESSO);

    const query = request.query as Record<string, string>;
    const busca = limpar(query.q, 120);
    const status = limpar(query.status, 60);
    const pagina = Math.max(1, Number(query.p ?? 1) || 1);

    const condicoes: string[] = [];
    const parametros: any[] = [];

    if (busca) {
      const alvos = colecao.camposBusca.map((campo) => `coalesce(${campo}::text,'')`).join(" || ' ' || ");
      parametros.push(`%${busca}%`);
      condicoes.push(`(${alvos}) ILIKE $${parametros.length}`);
    }
    if (status && colecao.status.includes(status)) {
      parametros.push(status);
      condicoes.push(`status = $${parametros.length}`);
    }

    const onde = condicoes.length ? `WHERE ${condicoes.join(' AND ')}` : '';
    const total = await contar(`SELECT count(*) AS total FROM ${colecao.tabela} ${onde}`, parametros);
    const campos = ['id', ...colecao.colunasLista.map((c) => c.campo)];

    const registros = await consultar(
      `SELECT ${campos.join(', ')} FROM ${colecao.tabela} ${onde} ORDER BY criado_em DESC LIMIT ${TAMANHO_PAGINA} OFFSET ${
        (pagina - 1) * TAMANHO_PAGINA
      }`,
      parametros
    );

    return reply.view('admin/lista', {
      titulo: colecao.rotulo,
      usuario: request.usuario,
      rotaAtual: `/admin/dados/${chave}`,
      colecao,
      registros,
      total,
      pagina,
      paginas: Math.max(1, Math.ceil(total / TAMANHO_PAGINA)),
      busca,
      status
    });
  });

  // ----------------------------------------------------- detalhe do registro
  app.get('/dados/:colecao/:id', { preHandler: exigirLogin }, async (request, reply) => {
    const { colecao: chave, id } = request.params as any;
    const colecao = colecoes[chave];
    if (!colecao) return reply.callNotFound();
    if (!podeColecao(request.usuario, chave)) return reply.code(403).send(SEM_ACESSO);

    const registro = await consultarUm(
      `SELECT ${await colunasSemBinario(colecao.tabela)} FROM ${colecao.tabela} WHERE id = $1`,
      [id]
    );
    if (!registro) return reply.callNotFound();
    // a política de privacidade promete registro de quem abriu cada relato (e cada pedido LGPD)
    if (chave === 'relatos' || chave === 'lgpd') {
      await registrarAuditoria({ usuario: request.usuario, acao: 'registro.aberto', entidade: colecao.tabela, entidadeId: id, ip: ipDe(request) });
    }

    return reply.view('admin/detalhe', {
      titulo: `${colecao.singular} · ${String(registro.protocolo ?? registro.nome ?? id).slice(0, 40)}`,
      usuario: request.usuario,
      rotaAtual: `/admin/dados/${chave}`,
      colecao,
      registro
    });
  });

  // atualizar status / observação / resposta
  app.post('/dados/:colecao/:id', { preHandler: exigirLogin }, async (request, reply) => {
    const { colecao: chave, id } = request.params as any;
    const colecao = colecoes[chave];
    if (!colecao) return reply.callNotFound();
    if (!podeColecao(request.usuario, chave)) return reply.code(403).send(SEM_ACESSO);

    const corpo = request.body as Record<string, string>;
    const novoStatus = limpar(corpo.status, 60);
    const atualizacoes: string[] = [];
    const parametros: any[] = [];

    if (colecao.status.includes(novoStatus)) {
      parametros.push(novoStatus);
      atualizacoes.push(`status = $${parametros.length}`);
    }
    if (typeof corpo.observacao === 'string' && ['contatos', 'candidaturas'].includes(chave)) {
      parametros.push(limpar(corpo.observacao, 4000));
      atualizacoes.push(`observacao = $${parametros.length}`);
    }
    if (typeof corpo.resposta === 'string' && ['lgpd', 'relatos'].includes(chave)) {
      parametros.push(limpar(corpo.resposta, 8000));
      atualizacoes.push(`resposta = $${parametros.length}`);
    }
    if (chave === 'lgpd' && ['atendida', 'recusada'].includes(novoStatus)) {
      atualizacoes.push('respondida_em = now()');
    }

    if (atualizacoes.length > 0) {
      parametros.push(id);
      await consultar(
        `UPDATE ${colecao.tabela} SET ${atualizacoes.join(', ')}${
          chave === 'consentimentos' ? '' : ', atualizado_em = now()'
        } WHERE id = $${parametros.length}`,
        parametros
      );
      await registrarAuditoria({
        usuario: request.usuario,
        acao: 'registro.atualizado',
        entidade: colecao.tabela,
        entidadeId: id,
        detalhes: { status: novoStatus },
        ip: ipDe(request)
      });
    }

    return reply.redirect(`/admin/dados/${chave}/${id}`);
  });

  // excluir registro (direito de eliminação da LGPD)
  app.post('/dados/:colecao/:id/excluir', { preHandler: exigirLogin }, async (request, reply) => {
    const { colecao: chave, id } = request.params as any;
    const colecao = colecoes[chave];
    if (!colecao) return reply.callNotFound();
    if (request.usuario?.papel !== 'admin') return reply.code(403).send('Só administradores podem excluir.');
    if (!podeColecao(request.usuario, chave)) return reply.code(403).send(SEM_ACESSO);

    // Contato: a exclusão passa por transação que informa quem pediu; se o lead já foi entregue ao Comercial, o banco
    // registra a pendência para confirmação pelo Comercial. Ver eliminacao-comercial.ts.
    let leadEntregue = false;
    if (colecao.tabela === 'contatos') {
      leadEntregue = (await excluirContatoPeloPainel(id, request.usuario.id)).leadEntregue;
    } else {
      await consultar(`DELETE FROM ${colecao.tabela} WHERE id = $1`, [id]);
    }
    await registrarAuditoria({
      usuario: request.usuario,
      acao: 'registro.excluido',
      entidade: colecao.tabela,
      entidadeId: id,
      detalhes: leadEntregue ? { pendenciaEliminacaoComercial: true } : undefined,
      ip: ipDe(request)
    });
    if (leadEntregue) return reply.redirect('/admin/eliminacoes-comercial?novo=1');
    return reply.redirect(`/admin/dados/${chave}`);
  });

  // download do currículo
  app.get('/dados/candidaturas/:id/arquivo', { preHandler: exigirLogin }, async (request, reply) => {
    if (!request.usuario?.verDados) return reply.code(403).send(SEM_ACESSO);
    const { id } = request.params as any;
    const registro = await consultarUm<{ arquivo_nome: string; arquivo_tipo: string; arquivo_dados: Buffer }>(
      'SELECT arquivo_nome, arquivo_tipo, arquivo_dados FROM candidaturas WHERE id = $1',
      [id]
    );
    if (!registro?.arquivo_dados) return reply.callNotFound();

    await registrarAuditoria({
      usuario: request.usuario,
      acao: 'curriculo.baixado',
      entidade: 'candidaturas',
      entidadeId: id,
      ip: ipDe(request)
    });

    reply.header('Content-Type', registro.arquivo_tipo || 'application/octet-stream');
    reply.header('Content-Disposition', cabecalhoAnexo(registro.arquivo_nome));
    return reply.send(registro.arquivo_dados);
  });

  // exportar CSV
  app.get('/dados/:colecao/exportar.csv', { preHandler: exigirLogin }, async (request, reply) => {
    const chave = (request.params as any).colecao;
    const colecao = colecoes[chave];
    if (!colecao) return reply.callNotFound();
    if (!podeColecao(request.usuario, chave)) return reply.code(403).send(SEM_ACESSO);

    const linhas = await consultar(
      `SELECT ${colecao.colunasCsv.join(', ')} FROM ${colecao.tabela} ORDER BY criado_em DESC LIMIT 5000`
    );
    await registrarAuditoria({
      usuario: request.usuario,
      acao: 'dados.exportados',
      entidade: colecao.tabela,
      detalhes: { linhas: linhas.length },
      ip: ipDe(request)
    });

    reply.header('Content-Type', 'text/csv; charset=utf-8');
    reply.header('Content-Disposition', `attachment; filename="${chave}-${new Date().toISOString().slice(0, 10)}.csv"`);
    return reply.send('\uFEFF' + paraCsv(linhas));
  });

  // ------------------------------------------------ eliminação no Comercial
  // Leads já entregues ao Comercial de contatos que o site apagou (LGPD/retenção).
  app.get('/eliminacoes-comercial', { preHandler: exigirLogin }, async (request, reply) => {
    if (!request.usuario?.verDados) return reply.code(403).send(SEM_ACESSO);
    const { novo, resultado } = request.query as { novo?: string; resultado?: string };
    return reply.view('admin/eliminacoes-comercial', {
      titulo: 'Eliminações no Comercial',
      usuario: request.usuario,
      rotaAtual: '/admin/eliminacoes-comercial',
      pendencias: await listarPendencias(),
      aviso: novo === '1' ? 'novo' : resultado
    });
  });

  app.post('/eliminacoes-comercial/:id/concluir', { preHandler: exigirLogin }, async (request, reply) => {
    if (request.usuario?.papel !== 'admin') return reply.code(403).send('Só administradores podem concluir.');
    const origem = request.headers['sec-fetch-site'];
    if (origem && origem !== 'same-origin' && origem !== 'none') return reply.code(403).send('Origem da requisição inválida.');
    const { id } = request.params as { id: string };
    const cfg = configComercial();
    const resultado = await concluirPendencia(id, request.usuario, cfg ? transporteMtls(cfg) : undefined, ipDe(request));
    if (resultado === 'nao_encontrada') return reply.callNotFound();
    return reply.redirect('/admin/eliminacoes-comercial?resultado=' + resultado);
  });

  // ------------------------------------------------------------- auditoria
  app.get('/auditoria', { preHandler: exigirLogin }, async (request, reply) => {
    if (!request.usuario?.verDados) return reply.code(403).send(SEM_ACESSO);
    const pagina = Math.max(1, Number((request.query as any).p ?? 1) || 1);
    const total = await contar('SELECT count(*) AS total FROM auditoria');
    const registros = await consultar(
      `SELECT id, usuario_email, acao, entidade, entidade_id, detalhes, ip, criado_em
         FROM auditoria ORDER BY criado_em DESC LIMIT 50 OFFSET ${(pagina - 1) * 50}`
    );
    return reply.view('admin/auditoria', {
      titulo: 'Trilha de auditoria',
      usuario: request.usuario,
      rotaAtual: '/admin/auditoria',
      registros,
      pagina,
      paginas: Math.max(1, Math.ceil(total / 50))
    });
  });

  // -------------------------------------------------------------- usuários
  app.get('/usuarios', { preHandler: exigirLogin }, async (request, reply) => {
    const usuarios = await consultar(
      'SELECT id, nome, email, papel, ativo, ultimo_acesso, criado_em FROM admin_usuarios ORDER BY criado_em'
    );
    return reply.view('admin/usuarios', {
      titulo: 'Usuários do painel',
      usuario: request.usuario,
      rotaAtual: '/admin/usuarios',
      usuarios,
      erro: null,
      aviso: limpar((request.query as any).aviso, 120) || null
    });
  });

  // Minha senha: a senha e a do SAE inteiro, conferida e trocada no sistema central (/v1/account/password) com a chave de
  // acesso da sessao e a senha atual. Quem troca derruba as sessoes da pessoa em todos os sistemas, inclusive esta.
  const telaUsuarios = async (request: FastifyRequest, reply: FastifyReply, status: number, erro: string | null) => {
    const usuarios = await consultar(
      'SELECT id, nome, email, papel, ativo, ultimo_acesso, criado_em FROM admin_usuarios ORDER BY criado_em'
    );
    return reply.code(status).view('admin/usuarios', {
      titulo: 'Usuários do painel',
      usuario: request.usuario,
      rotaAtual: '/admin/usuarios',
      usuarios,
      erro,
      aviso: null
    });
  };

  app.post('/minha-senha', { preHandler: exigirLogin, config: { rateLimit: { max: 10, timeWindow: '15 minutes' } } }, async (request, reply) => {
    const corpo = (request.body ?? {}) as Record<string, string>;
    const atual = String(corpo.senhaAtual ?? '');
    const nova = String(corpo.senhaNova ?? '');
    const repetida = String(corpo.senhaRepetida ?? '');

    let erro: string | null = null;
    if (!atual || atual.length > 1024) erro = 'A senha atual não confere.';
    else if (nova.length < 8) erro = 'A nova senha precisa de pelo menos 8 caracteres.';
    else if (nova.length > 1024) erro = 'A nova senha é longa demais.';
    else if (nova !== repetida) erro = 'A confirmação não bate com a nova senha.';
    else if (nova === atual) erro = 'A nova senha precisa ser diferente da atual.';
    if (erro) return telaUsuarios(request, reply, 400, erro);

    let resultado;
    try {
      resultado = await auth.trocarSenha(reply, request.sessaoAdmin!, atual, nova);
    } catch (e) {
      if (!(e instanceof ErroAuth)) throw e;
      reply.header('retry-after', '30');
      return telaUsuarios(request, reply, 503, 'Não foi possível alterar a senha agora. Tente de novo em instantes.');
    }
    if (resultado === 'senha_atual') return telaUsuarios(request, reply, 400, 'A senha atual não confere.');
    if (resultado === 'recusada') return telaUsuarios(request, reply, 400, 'A nova senha não foi aceita. Escolha outra, com pelo menos 8 caracteres.');
    if (resultado === 'limite') return telaUsuarios(request, reply, 429, ERRO_LIMITE);
    if (resultado === 'sessao') return reply.redirect('/admin/login');
    // as sessoes (locais e do sistema central) ja foram encerradas: so a trilha e o caminho de volta ao login
    await registrarAuditoria({ usuario: request.usuario!, acao: 'senha.alterada', ip: ipDe(request) });
    return reply.redirect('/admin/login?aviso=Senha+alterada.+Entre+de+novo.');
  });

  // Criar usuario do painel NAO grava senha: so o perfil (nome, e-mail, papel). Quem libera o acesso ao painel e o RH (aba de
  // sistemas da pessoa); no primeiro login, o perfil e vinculado a conta pelo e-mail exato (src/auth.ts).
  app.post('/usuarios', { preHandler: exigirLogin }, async (request, reply) => {
    if (request.usuario?.papel !== 'admin') return reply.code(403).send('Só administradores podem criar usuários.');
    const corpo = (request.body ?? {}) as Record<string, string>;
    const nome = limpar(corpo.nome, 120);
    const email = limpar(corpo.email, 200).toLowerCase();
    const papel = (PAPEIS as readonly string[]).includes(corpo.papel) ? corpo.papel : 'editor';

    let erro: string | null = null;
    if (!nome) erro = 'Escreva o nome.';
    else if (!emailValido(email)) erro = 'Confira o e-mail.';
    else if (await consultarUm('SELECT 1 FROM admin_usuarios WHERE lower(email) = $1', [email])) erro = 'Esse e-mail já tem perfil no painel.';
    if (erro) return telaUsuarios(request, reply, 400, erro);

    try {
      await consultar('INSERT INTO admin_usuarios (nome, email, papel) VALUES ($1,$2,$3)', [nome, email, papel]);
    } catch (e) {
      if ((e as { code?: string }).code !== '23505') throw e;
      return telaUsuarios(request, reply, 400, 'Esse e-mail já tem perfil no painel.');
    }
    await registrarAuditoria({
      usuario: request.usuario,
      acao: 'usuario.criado',
      entidade: 'admin_usuarios',
      detalhes: { email, papel },
      ip: ipDe(request)
    });
    return reply.redirect(`/admin/usuarios?aviso=${encodeURIComponent(AVISO_PERFIL_CRIADO)}`);
  });

  app.post('/usuarios/:id/alternar', { preHandler: exigirLogin }, async (request, reply) => {
    if (request.usuario?.papel !== 'admin') return reply.code(403).send('Só administradores podem fazer isso.');
    const { id } = request.params as any;
    if (id === request.usuario.id) return reply.redirect('/admin/usuarios?aviso=Você não pode desativar a si mesmo');
    await consultar('UPDATE admin_usuarios SET ativo = NOT ativo WHERE id = $1', [id]);
    await registrarAuditoria({
      usuario: request.usuario,
      acao: 'usuario.alternado',
      entidade: 'admin_usuarios',
      entidadeId: id,
      ip: ipDe(request)
    });
    return reply.redirect('/admin/usuarios?aviso=Acesso atualizado');
  });
}
