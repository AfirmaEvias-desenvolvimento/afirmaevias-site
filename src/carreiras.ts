// Trabalhe conosco (pedido do dono de 01/12/2026). O RH é a fonte das vagas: o servidor do site lê
// GET <RH>/api/publico/carreiras (vagas publicadas e abertas, áreas do banco de talentos, versão do aviso de candidatos) e
// renderiza as páginas. A candidatura NÃO passa pelo site: o navegador envia o formulário direto ao RH
// (POST <RH>/api/publico/candidaturas), e o site não guarda nada do candidato.
//
// O que vem do RH é tratado como entrada de terceiro: só os campos conhecidos, com tipo e tamanho conferidos (item fora do
// formato é descartado), e tudo vai para as views escapado (<%= %>). Cache de 60 s; com o RH fora do ar, a última leitura
// boa vale por até 30 min, depois a página diz que as vagas estão indisponíveis. Sem dependência nem import de config: os
// testes injetam o fetch.

export type VagaSite = {
  codigo: number;
  titulo: string;
  area: string;
  local: string;
  uf: string | null;
  tipoVinculo: string;
  tipoVinculoRotulo: string;
  modalidade: string;
  modalidadeRotulo: string;
  publicadaEm: string;
  inscricoesAte: string;
  descricao: string;
  responsabilidades: string | null;
  requisitos: string;
  diferenciais: string | null;
};
export type AreaSite = { id: string; nome: string; cargos: string[] };
export type Carreiras = {
  disponivel: boolean;
  vagas: VagaSite[];
  areas: AreaSite[];
  avisoVersao: string | null;
  curriculoMb: number;
};

const VINCULOS = ['efetivo', 'pj', 'estagiario', 'aprendiz', 'temporario'];
const MODALIDADES = ['presencial', 'hibrido', 'remoto'];
const DIA = /^\d{4}-\d{2}-\d{2}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CONTROLE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f​-‏‪-‮⁠-⁩]/g;

function texto(v: unknown, max: number, obrigatorio = true): string | null {
  if (typeof v !== 'string') {
    if (obrigatorio) throw new Error('campo');
    return null;
  }
  const t = v.replace(CONTROLE, '').trim();
  if (!t) {
    if (obrigatorio) throw new Error('campo');
    return null;
  }
  return t.slice(0, max);
}

/** Uma vaga do RH no formato do site; `null` se algo obrigatório faltar ou vier fora do formato. */
export function lerVaga(v: any): VagaSite | null {
  try {
    if (!v || typeof v !== 'object') return null;
    const codigo = Number(v.codigo);
    if (!Number.isInteger(codigo) || codigo < 1 || codigo > 2_000_000_000) return null;
    if (!VINCULOS.includes(v.tipo_vinculo) || !MODALIDADES.includes(v.modalidade)) return null;
    if (!DIA.test(String(v.publicada_em)) || !DIA.test(String(v.inscricoes_ate))) return null;
    const uf = typeof v.uf === 'string' && /^[A-Z]{2}$/.test(v.uf) ? v.uf : null;
    return {
      codigo,
      titulo: texto(v.titulo, 140)!,
      area: texto(v.area, 80)!,
      local: texto(v.local, 120)!,
      uf,
      tipoVinculo: v.tipo_vinculo,
      tipoVinculoRotulo: texto(v.tipo_vinculo_rotulo, 40)!,
      modalidade: v.modalidade,
      modalidadeRotulo: texto(v.modalidade_rotulo, 40)!,
      publicadaEm: v.publicada_em,
      inscricoesAte: v.inscricoes_ate,
      descricao: texto(v.descricao, 4000)!,
      responsabilidades: texto(v.responsabilidades, 4000, false),
      requisitos: texto(v.requisitos, 4000)!,
      diferenciais: texto(v.diferenciais, 2000, false),
    };
  } catch {
    return null;
  }
}

export function lerArea(a: any): AreaSite | null {
  try {
    if (!a || typeof a !== 'object' || typeof a.id !== 'string' || !UUID.test(a.id)) return null;
    const cargos = Array.isArray(a.cargos)
      ? a.cargos
          .map((c: unknown) => texto(c, 80, false))
          .filter((c: string | null): c is string => !!c)
          .slice(0, 40)
      : [];
    return { id: a.id.toLowerCase(), nome: texto(a.nome, 80)!, cargos };
  } catch {
    return null;
  }
}

/** Resposta do RH no formato do site. Lista fora do formato vira lista vazia; item ruim é descartado. */
export function lerCarreiras(corpo: any): Omit<Carreiras, 'disponivel'> {
  const vagas = Array.isArray(corpo?.vagas) ? corpo.vagas.slice(0, 100).map(lerVaga).filter(Boolean) : [];
  const areas = Array.isArray(corpo?.areas) ? corpo.areas.slice(0, 100).map(lerArea).filter(Boolean) : [];
  const versao = typeof corpo?.aviso_candidatos?.versao === 'string' && /^\d{4}-\d{2}-\d{2}(\.[0-9a-z]+)?$/.test(corpo.aviso_candidatos.versao)
    ? corpo.aviso_candidatos.versao
    : null;
  const bytes = Number(corpo?.curriculo?.tamanho_maximo);
  const curriculoMb = Number.isFinite(bytes) && bytes > 0 ? Math.max(1, Math.floor(bytes / (1024 * 1024))) : 5;
  return { vagas, areas, avisoVersao: versao, curriculoMb };
}

export const INDISPONIVEL: Carreiras = { disponivel: false, vagas: [], areas: [], avisoVersao: null, curriculoMb: 5 };

export type ClienteCarreiras = { buscar(agora?: number): Promise<Carreiras> };

/** Cliente com cache. `url` vazia = Trabalhe conosco desligado (sempre indisponível). */
export function criarClienteCarreiras(o: {
  url: string;
  fetch?: typeof fetch;
  ttlMs?: number;
  validadeMaximaMs?: number;
  tempoLimiteMs?: number;
  aoFalhar?: (motivo: string) => void;
}): ClienteCarreiras {
  const ttl = o.ttlMs ?? 60_000;
  const validade = o.validadeMaximaMs ?? 30 * 60_000;
  const buscarHttp = o.fetch ?? fetch;
  let cache: { dados: Carreiras; em: number } | null = null;
  let emAndamento: Promise<Carreiras> | null = null;

  async function ler(agora: number): Promise<Carreiras> {
    try {
      const r = await buscarHttp(`${o.url}/api/publico/carreiras`, {
        headers: { accept: 'application/json' },
        signal: AbortSignal.timeout(o.tempoLimiteMs ?? 4000),
        redirect: 'error',
      });
      if (!r.ok) throw new Error(`status ${r.status}`);
      const dados: Carreiras = { disponivel: true, ...lerCarreiras(await r.json()) };
      cache = { dados, em: agora };
      return dados;
    } catch (erro) {
      o.aoFalhar?.((erro as Error)?.name === 'TimeoutError' ? 'tempo esgotado' : String((erro as Error)?.message ?? 'falha').slice(0, 80));
      if (cache && agora - cache.em < validade) return cache.dados;
      return INDISPONIVEL;
    }
  }

  return {
    async buscar(agora = Date.now()) {
      if (!o.url) return INDISPONIVEL;
      if (cache && agora - cache.em < ttl) return cache.dados;
      emAndamento ??= ler(agora).finally(() => {
        emAndamento = null;
      });
      return emAndamento;
    },
  };
}

// ---------------------------------------------------------------- apresentação

/** Texto puro do RH em blocos: linhas que começam com "-", "•" ou "*" viram lista; o resto, parágrafos. */
export function blocos(t: string | null): ({ tipo: 'p'; texto: string } | { tipo: 'lista'; itens: string[] })[] {
  if (!t) return [];
  const saida: ({ tipo: 'p'; texto: string } | { tipo: 'lista'; itens: string[] })[] = [];
  for (const linha of t.split(/\r?\n/)) {
    const l = linha.trim();
    if (!l) continue;
    const item = /^[-•*]\s*(.+)$/.exec(l);
    const ultimo = saida[saida.length - 1];
    if (item) {
      if (ultimo?.tipo === 'lista') ultimo.itens.push(item[1]);
      else saida.push({ tipo: 'lista', itens: [item[1]] });
    } else saida.push({ tipo: 'p', texto: l });
  }
  return saida;
}

export const dataBR = (d: string) => (DIA.test(d) ? `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}` : d);
export const localDaVaga = (v: Pick<VagaSite, 'local' | 'uf'>) => (v.uf && !v.local.endsWith(`/${v.uf}`) ? `${v.local}/${v.uf}` : v.local);

/** Opções dos filtros (áreas e locais das vagas no ar), em ordem alfabética, sem repetição. */
export function opcoesFiltro(vagas: VagaSite[]) {
  const ordenar = (l: string[]) => [...new Set(l)].sort((a, b) => a.localeCompare(b, 'pt-BR'));
  return { areas: ordenar(vagas.map((v) => v.area)), locais: ordenar(vagas.map(localDaVaga)) };
}

export function filtrarVagas(vagas: VagaSite[], f: { area?: string; local?: string }) {
  return vagas.filter((v) => (!f.area || v.area === f.area) && (!f.local || localDaVaga(v) === f.local));
}

/** JSON-LD JobPosting (vagas no Google). `</script>` dentro do texto não fecha a tag: `<` sai escapado. */
export function jobPosting(v: VagaSite, o: { siteUrl: string; empresa: { nome: string; logo: string } }) {
  const tipos: Record<string, string> = { efetivo: 'FULL_TIME', pj: 'CONTRACTOR', estagiario: 'INTERN', aprendiz: 'OTHER', temporario: 'TEMPORARY' };
  const json = {
    '@context': 'https://schema.org',
    '@type': 'JobPosting',
    title: v.titulo,
    description: [v.descricao, v.responsabilidades, v.requisitos, v.diferenciais].filter(Boolean).join('\n\n'),
    identifier: { '@type': 'PropertyValue', name: o.empresa.nome, value: String(v.codigo) },
    datePosted: v.publicadaEm,
    validThrough: `${v.inscricoesAte}T23:59:59-03:00`,
    employmentType: tipos[v.tipoVinculo] ?? 'OTHER',
    hiringOrganization: { '@type': 'Organization', name: o.empresa.nome, sameAs: o.siteUrl, logo: o.empresa.logo },
    jobLocation: { '@type': 'Place', address: { '@type': 'PostalAddress', addressLocality: v.local, ...(v.uf ? { addressRegion: v.uf } : {}), addressCountry: 'BR' } },
    ...(v.modalidade === 'remoto' ? { jobLocationType: 'TELECOMMUTE' } : {}),
    url: `${o.siteUrl}/trabalhe-conosco/vagas/${v.codigo}`,
  };
  return JSON.stringify(json).replace(/</g, '\\u003c');
}

/** Mensagens da volta do formulário enviado sem JavaScript (o RH redireciona para /trabalhe-conosco/retorno?r=...). */
export const RETORNOS: Record<string, { ok: boolean; titulo: string; texto: string }> = {
  'ok-vaga': {
    ok: true,
    titulo: 'Candidatura recebida',
    texto: 'O RH analisa cada candidatura e entra em contato pelo e-mail ou telefone informados se o seu perfil seguir no processo.',
  },
  'ok-banco': {
    ok: true,
    titulo: 'Cadastro recebido',
    texto: 'Você está no banco de talentos. Quando abrir uma vaga na sua área, o RH pode entrar em contato pelo e-mail ou telefone informados.',
  },
  dados: { ok: false, titulo: 'Confira os dados', texto: 'Algum campo veio vazio ou fora do formato. Volte, confira o formulário e envie de novo.' },
  curriculo: { ok: false, titulo: 'Confira o currículo', texto: 'O currículo precisa ser um arquivo PDF de até 5 MB, sem scripts nem anexos.' },
  limite: { ok: false, titulo: 'Muitos envios', texto: 'Recebemos muitos envios em pouco tempo. Tente de novo mais tarde.' },
  'vaga-encerrada': {
    ok: false,
    titulo: 'Vaga encerrada',
    texto: 'Esta vaga não está mais recebendo candidaturas. Você pode se cadastrar no banco de talentos.',
  },
  erro: { ok: false, titulo: 'Não deu para enviar', texto: 'Não conseguimos registrar agora. Tente de novo em alguns minutos.' },
};
