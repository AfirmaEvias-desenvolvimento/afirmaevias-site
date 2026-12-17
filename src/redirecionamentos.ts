import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';

// Endereços do WordPress antigo, trocado por este site em 07/12/2026. O Google e os links externos ainda apontam
// para os caminhos de lá: com barra no fim (/servicos/), com outro nome (/trabalhe-com-a-gente) ou em rotas do WordPress
// (/wp-login.php). Tudo é resolvido ANTES da página 404, só em respostas que seriam 404 (a exceção é /?p=N, que cai na home).

/** Destino fixo de um endereço do WordPress antigo. `query`: leva a query string junto (utm_*, etc.). */
export const MAPA_LEGADO: Record<string, { para: string; query: boolean }> = {
  '/trabalhe-com-a-gente': { para: '/trabalhe-conosco', query: true },
  '/clientes-e-cases': { para: '/servicos', query: true },
  '/menu': { para: '/', query: true },
  '/teste_menu': { para: '/', query: true },
  '/sample-page': { para: '/', query: true },
  '/2025/05/05/hello-world': { para: '/', query: true },
  '/category/uncategorized': { para: '/', query: true },
  '/feed': { para: '/', query: false },
  '/comments/feed': { para: '/', query: false },
  '/wp-sitemap.xml': { para: '/sitemap.xml', query: false },
  '/sitemap_index.xml': { para: '/sitemap.xml', query: false }
};

/**
 * Documentos publicados no WordPress (17/12/2026): o Google e links externos ainda pedem estes PDFs, que davam 410 "Gone". Vão
 * para o documento atual; o comunicado da 17025 não tem PDF aqui e vai para o trecho do comunicado na página de acreditação.
 * Chave em minúsculas, comparada sem diferença de maiúscula; só GET/HEAD (vem antes do 410 de /wp-content/).
 */
export const DOCUMENTOS_LEGADOS: Record<string, string> = {
  '/wp-content/uploads/2025/07/certificado-iso-9001.pdf': '/documentos/certificado-iso-9001.pdf',
  '/wp-content/uploads/2025/07/certificado-iso_iec-17025.pdf': '/acreditacao-e-certificacao#comunicado-17025',
  '/wp-content/uploads/2025/10/codigo-de-etica-e-conduta-ae.pdf': '/documentos/codigo-de-etica-e-conduta.pdf'
};

/** Rotas do WordPress que não existem aqui: 410 Gone (alvo de robô; não vai para a home). */
const GONE = [/^\/wp-admin(\/|$)/, /^\/wp-login\.php$/, /^\/xmlrpc\.php$/, /^\/wp-content\//, /^\/wp-includes\//];

/** Parâmetros de query do WordPress que, na home, não significam nada aqui (/?p=12, /?page_id=7). */
const QUERY_WP_NA_HOME = ['p', 'page_id', 'cat', 'tag', 'author', 'attachment_id'];

/** Prefixos onde a barra no fim não é reescrita (painel e API). */
const SEM_REESCRITA = ['/admin', '/api', '/health'];

function partes(url: string) {
  const i = url.indexOf('?');
  return i < 0 ? { caminho: url, query: '' } : { caminho: url.slice(0, i), query: url.slice(i) };
}

const semBarraFinal = (caminho: string) => caminho.replace(/\/+$/, '');

/**
 * Decide o que fazer com um endereço que o site não serve: { status: 301, location } | { status: 410 } | null (404 normal).
 * `paginas` diz se um caminho sem barra é uma página (GET) deste site. Puro: sem Fastify, fácil de testar.
 */
export function resolverLegado(
  metodo: string,
  url: string,
  paginas: (caminho: string) => boolean
): { status: 301; location: string } | { status: 410 } | null {
  const { caminho, query } = partes(url);
  const minusculo = caminho.toLowerCase();
  const documento = DOCUMENTOS_LEGADOS[minusculo];
  if (documento && (metodo === 'GET' || metodo === 'HEAD')) return { status: 301, location: documento };
  if (GONE.some((re) => re.test(minusculo))) return { status: 410 };
  if (metodo !== 'GET' && metodo !== 'HEAD') return null;

  const base = semBarraFinal(caminho);
  const fixo = MAPA_LEGADO[base.toLowerCase()];
  if (fixo) return { status: 301, location: fixo.para + (fixo.query ? query : '') };

  // barra no fim: só se a página existir sem a barra (assim o destino é 200 e não há laço), nunca "/" nem painel/API
  if (base !== '' && base !== caminho && !SEM_REESCRITA.some((p) => base === p || base.startsWith(`${p}/`)) && paginas(base)) {
    return { status: 301, location: base + query };
  }
  return null;
}

/** /?p=12, /?page_id=7 (sem outro caminho): 301 para / sem a query. */
export function ehQueryDeWordpressNaHome(url: string): boolean {
  const { caminho, query } = partes(url);
  if (caminho !== '/' || !query) return false;
  const nomes = new URLSearchParams(query.slice(1));
  return QUERY_WP_NA_HOME.some((n) => nomes.has(n));
}

/**
 * Liga os redirecionamentos do WordPress antigo. Chamar ANTES de registrar as rotas (o hook onRoute precisa vê-las) e no
 * lugar de app.setNotFoundHandler: `naoEncontrado` segue sendo a 404 de tudo que não for endereço antigo.
 */
export function instalarRedirecionamentosLegados(
  app: FastifyInstance,
  naoEncontrado: (req: FastifyRequest, reply: FastifyReply) => unknown
) {
  const estaticas = new Set<string>(); // GET sem parâmetro: "/servicos"
  const comParametro: RegExp[] = []; // GET com :param: "/trabalhe-conosco/vagas/:codigo"

  app.addHook('onRoute', (rota) => {
    const metodos = Array.isArray(rota.method) ? rota.method : [rota.method];
    if (!metodos.includes('GET') || rota.url.includes('*')) return; // o curinga dos estáticos não é página
    const url = semBarraFinal(rota.url);
    if (!url) return;
    if (!url.includes(':')) {
      estaticas.add(url);
      return;
    }
    const re = url
      .split('/')
      .map((p) => (p.startsWith(':') ? '[^/]+' : p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
      .join('/');
    comParametro.push(new RegExp(`^${re}$`));
  });
  const paginas = (caminho: string) => estaticas.has(caminho) || comParametro.some((re) => re.test(caminho));

  // /?p=12 e /?page_id=7 caem na rota "/", que existe: por isso o hook de entrada e não o 404
  app.addHook('onRequest', async (req, reply) => {
    if ((req.method === 'GET' || req.method === 'HEAD') && ehQueryDeWordpressNaHome(req.url)) {
      return reply.redirect('/', 301);
    }
  });

  app.setNotFoundHandler((req, reply) => {
    const decisao = resolverLegado(req.method, req.url, paginas);
    if (decisao?.status === 301) return reply.redirect(decisao.location, 301);
    if (decisao?.status === 410) {
      return reply.code(410).header('Cache-Control', 'public, max-age=3600').type('text/plain; charset=utf-8').send('Gone');
    }
    return naoEncontrado(req, reply);
  });
}
