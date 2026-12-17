// Endereços do WordPress antigo no site novo: 301 antes da 404, 410 para rotas do WordPress, sem laço.
// Monta o site como o server.ts (instalarRedirecionamentosLegados antes das rotas, estáticos, rotas reais, views), sem banco.
import { test } from 'vitest';
import assert from 'node:assert/strict';
import path from 'node:path';
import Fastify from 'fastify';
import view from '@fastify/view';
import ejs from 'ejs';
process.env.DATABASE_URL ??= 'postgres://sem-uso:sem-uso@127.0.0.1:1/sem-uso'; // config.ts exige a variável; nada conecta
process.env.SITE_URL = 'https://afirmaevias.com.br';
const { config } = await import('./config.js');
const conteudo = await import('./content.js');
const { asset } = await import('./assets.js');
const { dadosEstruturados } = await import('./seo.js');
const { linhasDeTitulo } = await import('./utils.js');
const { naoEncontrado } = await import('./nao-encontrado.js');
const { registrarEstaticos } = await import('./estaticos.js');
const { cabecalhosDeSeguranca } = await import('./cabecalhos.js');
const { rotasSite } = await import('./routes/site.js');
const { rotasCarreiras } = await import('./routes/carreiras.js');
const { INDISPONIVEL } = await import('./carreiras.js');
const { instalarRedirecionamentosLegados, resolverLegado } = await import('./redirecionamentos.js');

async function app() {
  const a = Fastify();
  instalarRedirecionamentosLegados(a, naoEncontrado);
  await registrarEstaticos(a, true);
  await a.register(view, {
    engine: { ejs },
    root: path.resolve(process.cwd(), 'src/views'),
    viewExt: 'ejs',
    defaultContext: {
      siteUrl: config.siteUrl,
      navegacao: conteudo.navegacao,
      empresa: conteudo.empresa,
      cookiesCategorias: conteudo.cookies.categorias,
      heroiPorRota: conteudo.heroiPorRota,
      asset,
      dadosEstruturados,
      linhas: linhasDeTitulo
    }
  });
  cabecalhosDeSeguranca(a, true);
  await a.register(rotasSite, { vagasNoAr: async () => ['/trabalhe-conosco/vagas/7'] });
  await a.register(rotasCarreiras, { cliente: { buscar: async () => INDISPONIVEL }, rhUrl: '', siteUrl: config.siteUrl });
  // como no server.ts: a rota do painel é registrada com prefixo
  await a.register(async (p) => { p.get('/login', async () => 'login'); p.get('/', async () => 'painel'); }, { prefix: '/admin' });
  a.post('/api/consentimento', async () => ({ ok: true }));
  a.setErrorHandler((_e, _req, reply) => reply.code(500).type('text/plain').send('erro interno'));
  return a;
}

const PAGINAS = [
  '/afirma-evias', '/servicos', '/aplicativo', '/acreditacao-e-certificacao', '/programa-de-integridade',
  '/trabalhe-conosco', '/contato', '/politica-de-privacidade', '/termos-de-uso', '/portal-do-titular', '/acessibilidade'
];

test('páginas existentes sem barra continuam 200 (e a home também)', async () => {
  const a = await app();
  try {
    for (const url of ['/', ...PAGINAS]) {
      const r = await a.inject({ method: 'GET', url });
      assert.equal(r.statusCode, 200, url);
    }
  } finally {
    await a.close();
  }
});

test('barra no fim: 301 para o caminho sem a barra, em todas as páginas, com a query preservada', async () => {
  const a = await app();
  try {
    for (const url of PAGINAS) {
      const r = await a.inject({ method: 'GET', url: `${url}/` });
      assert.equal(r.statusCode, 301, url);
      assert.equal(r.headers.location, url);
      const h = await a.inject({ method: 'HEAD', url: `${url}/` });
      assert.equal(h.statusCode, 301);
      assert.equal(h.headers.location, url);
    }
    const q = await a.inject({ method: 'GET', url: '/servicos/?utm_source=google&x=1' });
    assert.equal(q.statusCode, 301);
    assert.equal(q.headers.location, '/servicos?utm_source=google&x=1');
    // várias barras: uma só vez, direto para o destino
    const v = await a.inject({ method: 'GET', url: '/servicos///' });
    assert.equal(v.statusCode, 301);
    assert.equal(v.headers.location, '/servicos');
    // rota com parâmetro (vaga) também
    const vaga = await a.inject({ method: 'GET', url: '/trabalhe-conosco/vagas/7/' });
    assert.equal(vaga.statusCode, 301);
    assert.equal(vaga.headers.location, '/trabalhe-conosco/vagas/7');
  } finally {
    await a.close();
  }
});

test('barra no fim: sem laço (o destino responde 200) e sem mexer em página inexistente, painel, API e estáticos', async () => {
  const a = await app();
  try {
    for (const url of PAGINAS) {
      const r1 = await a.inject({ method: 'GET', url: `${url}/` });
      const r2 = await a.inject({ method: 'GET', url: String(r1.headers.location) });
      assert.equal(r2.statusCode, 200, `${url}: destino do 301 tem de ser 200, não outro redirecionamento`);
    }
    // não existe sem a barra: 404 de verdade, não 301
    for (const url of ['/nao-existe/', '/servicos/x/', '/cliente/']) {
      const r = await a.inject({ method: 'GET', url });
      assert.equal(r.statusCode, 404, url);
      assert.equal(r.headers.location, undefined);
    }
    // painel e API ficam como estão; estático com barra é 404 como antes
    for (const url of ['/admin/', '/admin/login/', '/api/consentimento/', '/css/', '/css/site.css/']) {
      const r = await a.inject({ method: 'GET', url });
      assert.notEqual(r.statusCode, 301, url);
      assert.equal(r.headers.location, undefined, url);
    }
    // a home com barra é a própria home
    assert.equal((await a.inject({ method: 'GET', url: '/' })).statusCode, 200);
    // POST com barra não é redirecionado (o navegador viraria GET): 404 como antes
    const post = await a.inject({ method: 'POST', url: '/contato/', payload: {} });
    assert.equal(post.statusCode, 404);
    assert.equal(post.headers.location, undefined);
    // estáticos e API sem barra seguem iguais
    assert.equal((await a.inject({ method: 'GET', url: '/css/site.css' })).statusCode, 200);
    assert.equal((await a.inject({ method: 'POST', url: '/api/consentimento', payload: {} })).statusCode, 200);
    assert.equal((await a.inject({ method: 'GET', url: '/admin/login' })).statusCode, 200);
  } finally {
    await a.close();
  }
});

test('mapa fixo do WordPress antigo: 301 com ou sem barra final, sem laço', async () => {
  const a = await app();
  try {
    const casos: Array<[string, string]> = [
      ['/trabalhe-com-a-gente', '/trabalhe-conosco'],
      ['/clientes-e-cases', '/servicos'],
      ['/menu', '/'],
      ['/teste_menu', '/'],
      ['/sample-page', '/'],
      ['/2025/05/05/hello-world', '/'],
      ['/category/uncategorized', '/'],
      ['/feed', '/'],
      ['/comments/feed', '/'],
      ['/wp-sitemap.xml', '/sitemap.xml'],
      ['/sitemap_index.xml', '/sitemap.xml']
    ];
    for (const [de, para] of casos) {
      for (const url of [de, `${de}/`]) {
        const r = await a.inject({ method: 'GET', url });
        assert.equal(r.statusCode, 301, url);
        assert.equal(r.headers.location, para, url);
        const destino = await a.inject({ method: 'GET', url: para });
        assert.equal(destino.statusCode, 200, `${url} → ${para}`);
      }
    }
    // a query vai junto nas páginas (utm), não nos feeds e sitemaps
    const utm = await a.inject({ method: 'GET', url: '/trabalhe-com-a-gente/?utm_source=x' });
    assert.equal(utm.headers.location, '/trabalhe-conosco?utm_source=x');
    const feed = await a.inject({ method: 'GET', url: '/feed/?feed=rss2' });
    assert.equal(feed.headers.location, '/');
    const mapa = await a.inject({ method: 'GET', url: '/wp-sitemap.xml?x=1' });
    assert.equal(mapa.headers.location, '/sitemap.xml');
    // maiúsculas (o WordPress aceitava)
    const maius = await a.inject({ method: 'GET', url: '/Clientes-e-Cases/' });
    assert.equal(maius.statusCode, 301);
    assert.equal(maius.headers.location, '/servicos');
  } finally {
    await a.close();
  }
});

test('rotas do WordPress: 410 Gone curto, em qualquer método, sem página pesada e sem ir para a home', async () => {
  const a = await app();
  try {
    const urls = [
      '/wp-admin', '/wp-admin/', '/wp-admin/admin-ajax.php', '/wp-admin/install.php?x=1', '/wp-login.php', '/wp-login.php?redirect_to=/',
      '/xmlrpc.php', '/wp-content/uploads/2025/05/foto.jpg', '/wp-content/plugins/x/readme.txt', '/wp-includes/js/jquery/jquery.min.js',
      '/WP-Login.php'
    ];
    for (const url of urls) {
      for (const method of ['GET', 'HEAD', 'POST'] as const) {
        const r = await a.inject({ method, url });
        assert.equal(r.statusCode, 410, `${method} ${url}`);
        assert.equal(r.headers.location, undefined, `${method} ${url}`);
        if (method !== 'HEAD') assert.equal(r.body, 'Gone');
        assert.match(String(r.headers['content-type']), /^text\/plain/);
      }
    }
    // parecido não é WordPress: segue 404 comum, com a página do site
    for (const url of ['/wp-adminx', '/wp-contentx/a', '/wp']) {
      const r = await a.inject({ method: 'GET', url });
      assert.equal(r.statusCode, 404, url);
    }
  } finally {
    await a.close();
  }
});

test('/?p=N e /?page_id=N na home: 301 para / sem a query; a home com outra query segue 200', async () => {
  const a = await app();
  try {
    for (const url of ['/?p=123', '/?page_id=45', '/?p=1&utm_source=x', '/?cat=3']) {
      const r = await a.inject({ method: 'GET', url });
      assert.equal(r.statusCode, 301, url);
      assert.equal(r.headers.location, '/', url);
    }
    for (const url of ['/?utm_source=google', '/?gclid=abc', '/?preview=1']) {
      const r = await a.inject({ method: 'GET', url });
      assert.equal(r.statusCode, 200, url);
    }
    // destino do 301 é 200: sem laço
    assert.equal((await a.inject({ method: 'GET', url: '/' })).statusCode, 200);
  } finally {
    await a.close();
  }
});

test('o que não é endereço antigo segue 404 comum (com a página 404 do site)', async () => {
  const a = await app();
  try {
    const r = await a.inject({ method: 'GET', url: '/qualquer-coisa' });
    assert.equal(r.statusCode, 404);
    assert.match(r.body, /Página não encontrada|não existe/i);
    const adm = await a.inject({ method: 'GET', url: '/admin/nada' });
    assert.equal(adm.statusCode, 404);
  } finally {
    await a.close();
  }
});

test('resolverLegado: função pura, sem laço (o destino de um 301 nunca é redirecionado de novo)', () => {
  const paginas = (c: string) => ['/servicos', '/contato'].includes(c);
  const destinos = [
    '/servicos/', '/contato//', '/trabalhe-com-a-gente', '/clientes-e-cases/', '/menu', '/feed/', '/wp-sitemap.xml', '/sitemap_index.xml/'
  ];
  for (const url of destinos) {
    const d = resolverLegado('GET', url, paginas);
    assert.equal(d?.status, 301, url);
    if (d?.status === 301) {
      const loc = d.location.split('?')[0];
      assert.equal(resolverLegado('GET', loc, paginas), null, `${url} → ${loc} não pode redirecionar de novo`);
    }
  }
  assert.equal(resolverLegado('GET', '/servicos', paginas), null);
  assert.equal(resolverLegado('GET', '/', paginas), null);
  assert.deepEqual(resolverLegado('DELETE', '/wp-login.php', paginas), { status: 410 });
});

test('robots.txt aponta o sitemap do SITE_URL e favicon e ícones respondem', async () => {
  const a = await app();
  try {
    const robots = await a.inject({ method: 'GET', url: '/robots.txt' });
    assert.equal(robots.statusCode, 200);
    assert.match(robots.body, /^Sitemap: https:\/\/afirmaevias\.com\.br\/sitemap\.xml$/m);
    assert.doesNotMatch(robots.body, /www\.|institucional\./);

    const mapa = await a.inject({ method: 'GET', url: '/sitemap.xml' });
    assert.equal(mapa.statusCode, 200);
    assert.match(mapa.body, /<loc>https:\/\/afirmaevias\.com\.br\/servicos<\/loc>/);
    assert.match(mapa.body, /<loc>https:\/\/afirmaevias\.com\.br\/trabalhe-conosco\/vagas\/7<\/loc>/);

    for (const [url, tipo] of [
      ['/favicon.ico', /^image\//],
      ['/img/favicon.png', /^image\/png/],
      ['/img/favicon-32.png', /^image\/png/],
      ['/img/favicon-96.png', /^image\/png/],
      ['/img/favicon-192.png', /^image\/png/],
      ['/img/apple-touch-icon.png', /^image\/png/],
      ['/site.webmanifest', /./]
    ] as const) {
      const r = await a.inject({ method: 'GET', url });
      assert.equal(r.statusCode, 200, url);
      assert.match(String(r.headers['content-type']), tipo, url);
      assert.ok(r.rawPayload.length > 100, url);
    }
  } finally {
    await a.close();
  }
});

test('security.txt (RFC 9116): contato, validade, idioma e endereço canônico, em texto puro', async () => {
  const a = await app();
  try {
    const r = await a.inject({ method: 'GET', url: '/.well-known/security.txt' });
    assert.equal(r.statusCode, 200);
    assert.match(String(r.headers['content-type']), /^text\/plain/);
    assert.match(r.body, /^Contact: mailto:privacidade@afirmaevias\.com\.br$/m);
    assert.match(r.body, /^Expires: \d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/m);
    assert.match(r.body, /^Canonical: https:\/\/afirmaevias\.com\.br\/\.well-known\/security\.txt$/m);
    assert.match(r.body, /^Preferred-Languages: pt-BR, en$/m);
  } finally {
    await a.close();
  }
});

test('PDFs do WordPress (ISO 9001, comunicado 17025, Código de Ética): 301 para o documento atual em vez de 410', async () => {
  const a = await app();
  try {
    const casos: [string, string][] = [
      ['/wp-content/uploads/2025/07/Certificado-ISO-9001.pdf', '/documentos/certificado-iso-9001.pdf'],
      ['/wp-content/uploads/2025/07/Certificado-ISO_IEC-17025.pdf', '/acreditacao-e-certificacao#comunicado-17025'],
      ['/wp-content/uploads/2025/10/Codigo-de-Etica-e-Conduta-AE.pdf', '/documentos/codigo-de-etica-e-conduta.pdf']
    ];
    for (const [antigo, atual] of casos) {
      for (const method of ['GET', 'HEAD'] as const) {
        const r = await a.inject({ method, url: antigo });
        assert.equal(r.statusCode, 301, `${method} ${antigo}`);
        assert.equal(r.headers.location, atual);
      }
      // o destino existe (200), sem novo redirecionamento
      const destino = await a.inject({ method: 'GET', url: atual.split('#')[0] });
      assert.equal(destino.statusCode, 200, atual);
      // POST continua 410, como o resto do /wp-content/
      assert.equal((await a.inject({ method: 'POST', url: antigo })).statusCode, 410);
    }
    // outro arquivo do mesmo mês segue 410
    assert.equal((await a.inject({ method: 'GET', url: '/wp-content/uploads/2025/07/outro.pdf' })).statusCode, 410);
  } finally {
    await a.close();
  }
});
