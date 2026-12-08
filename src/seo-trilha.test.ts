// Trilha de navegação (BreadcrumbList) nos dados estruturados, 08/12/2026.
// O Search Console apontou erro crítico "O campo itemListElement não foi encontrado": a home referenciava
// `breadcrumb: { '@id': '/#trilha' }` sem que o nó existisse no grafo. Aqui se percorrem todas as rotas que o site
// gera (as do sitemap, vagas, erros, páginas sem indexação) e se confere o HTML final servido.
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
const { rotasSite } = await import('./routes/site.js');
const { rotasCarreiras } = await import('./routes/carreiras.js');
const { naoEncontrado } = await import('./nao-encontrado.js');
const c = await import('./carreiras.js');

const BASE = 'https://afirmaevias.com.br';

const vagaRh = (codigo: number, titulo: string) => ({
  codigo, titulo, area: 'Laboratório', local: 'Curitiba', uf: 'PR', tipo_vinculo: 'efetivo', tipo_vinculo_rotulo: 'Efetivo (CLT)',
  modalidade: 'presencial', modalidade_rotulo: 'Presencial', publicada_em: '2026-12-01', inscricoes_ate: '2026-12-31',
  descricao: 'Ensaios de solo e concreto em obras rodoviárias.', responsabilidades: '- Executar ensaios', requisitos: 'Curso técnico.', diferenciais: null
});
const dadosRh = {
  disponivel: true,
  ...c.lerCarreiras({
    vagas: [vagaRh(12, 'Laboratorista de solos'), vagaRh(13, 'Topógrafo')],
    areas: [{ id: '6f1c2f4e-7d0a-4a43-9d7e-0f3c5b8a1e21', nome: 'Laboratório', cargos: ['Laboratorista'] }]
  })
};

async function app() {
  const a = Fastify();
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
  const cliente = { buscar: async () => dadosRh };
  await a.register(rotasSite, { vagasNoAr: async () => dadosRh.vagas.map((v) => `/trabalhe-conosco/vagas/${v.codigo}`) });
  await a.register(rotasCarreiras, { cliente, rhUrl: '', siteUrl: config.siteUrl });
  a.setNotFoundHandler(naoEncontrado);
  a.setErrorHandler((erro, _req, reply) => reply.code(500).type('text/plain').send(String(erro)));
  return a;
}

type No = Record<string, any>;

function blocosJsonLd(html: string): unknown[] {
  return [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map((m) => JSON.parse(m[1]));
}

// todos os objetos do JSON-LD, em qualquer profundidade
function todosOsObjetos(valor: unknown, saida: No[] = []): No[] {
  if (Array.isArray(valor)) valor.forEach((v) => todosOsObjetos(v, saida));
  else if (valor && typeof valor === 'object') {
    saida.push(valor as No);
    Object.values(valor).forEach((v) => todosOsObjetos(v, saida));
  }
  return saida;
}

const tipoDe = (n: No) => ([] as string[]).concat(n['@type'] ?? []);

/** Regras do Google para o BreadcrumbList + referências por @id que existem de fato no grafo. */
function conferirTrilhas(blocos: unknown[], rotulo: string) {
  const objetos = blocos.flatMap((b) => todosOsObjetos(b));
  const definidos = new Set(objetos.filter((o) => typeof o['@id'] === 'string' && Object.keys(o).length > 1).map((o) => o['@id'] as string));

  const trilhas = objetos.filter((o) => tipoDe(o).includes('BreadcrumbList'));
  for (const t of trilhas) {
    const itens = t.itemListElement;
    assert.ok(Array.isArray(itens) && itens.length >= 2, `${rotulo}: BreadcrumbList sem itemListElement com 2 itens ou mais`);
    itens.forEach((i: No, k: number) => {
      assert.deepEqual(tipoDe(i), ['ListItem'], `${rotulo}: item ${k + 1} não é ListItem`);
      assert.equal(i.position, k + 1, `${rotulo}: position fora de ordem`);
      assert.ok(typeof i.name === 'string' && i.name.trim() !== '', `${rotulo}: item ${k + 1} sem name`);
      if (k < itens.length - 1) assert.ok(i.item, `${rotulo}: só o último item pode ficar sem item`);
      if (i.item !== undefined) {
        assert.ok(typeof i.item === 'string' && i.item.startsWith(`${BASE}/`), `${rotulo}: item ${k + 1} sem URL absoluta (${i.item})`);
      }
    });
    assert.equal(itens[0].name, 'Início', rotulo);
    assert.equal(itens[0].item, `${BASE}/`, rotulo);
  }

  // `breadcrumb` precisa apontar para um BreadcrumbList presente no grafo
  const idsDeTrilha = new Set(trilhas.map((t) => t['@id']));
  for (const o of objetos) {
    if (o.breadcrumb === undefined) continue;
    const ref = typeof o.breadcrumb === 'string' ? o.breadcrumb : o.breadcrumb['@id'];
    assert.ok(idsDeTrilha.has(ref), `${rotulo}: breadcrumb aponta para ${ref}, que não existe no grafo`);
  }
  // nenhuma referência por @id (objeto só com @id) a nó inexistente, e nenhum @id de trilha sem trilha
  for (const o of objetos) {
    if (typeof o['@id'] === 'string' && Object.keys(o).length === 1) {
      assert.ok(definidos.has(o['@id']), `${rotulo}: referência ${o['@id']} sem nó no grafo`);
    }
  }
  assert.equal(new Set(trilhas.map((t) => t['@id'])).size, trilhas.length, `${rotulo}: trilha duplicada`);
  return trilhas;
}

async function rotasGeradas(a: Awaited<ReturnType<typeof app>>) {
  const sitemap = (await a.inject({ method: 'GET', url: '/sitemap.xml' })).body;
  const doSitemap = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1].replace(BASE, '') || '/');
  return [
    ...doSitemap,
    // fora do sitemap: noindex, encerradas, 404 e redirecionamentos
    '/trabalhe-conosco/vagas/12-laboratorista-de-solos',
    '/trabalhe-conosco/vagas/999',
    '/trabalhe-conosco/retorno?r=ok&vaga=12',
    '/trabalhe-conosco/retorno',
    '/bruno_magalhaes',
    '/trabalhe-com-a-gente',
    '/rota-que-nao-existe',
    '/servicos/pagina-que-nao-existe'
  ];
}

test('todas as rotas geradas: todo BreadcrumbList tem itemListElement válido e nenhuma referência fica solta', async () => {
  const a = await app();
  try {
    const rotas = await rotasGeradas(a);
    assert.ok(rotas.length >= 25, `poucas rotas percorridas (${rotas.length})`);
    let comTrilha = 0;
    for (const rota of rotas) {
      const r = await a.inject({ method: 'GET', url: rota });
      const html = r.body;
      assert.doesNotMatch(html, /itemtype=["'][^"']*BreadcrumbList|typeof=["'][^"']*BreadcrumbList|data-vocab/i, `${rota}: microdata/RDFa de trilha`);
      if (!/<script type="application\/ld\+json">/.test(html)) continue; // redirecionamento ou resposta sem HTML
      comTrilha += conferirTrilhas(blocosJsonLd(html), `${rota} (${r.statusCode})`).length;
    }
    assert.ok(comTrilha >= 15, `esperava trilhas nas páginas internas (${comTrilha})`);
  } finally {
    await a.close();
  }
});

test('home, 404, erro, protocolo e retorno não levam trilha nem referência a ela', async () => {
  const a = await app();
  try {
    for (const rota of ['/', '/rota-que-nao-existe', '/trabalhe-conosco/vagas/999', '/trabalhe-conosco/retorno?r=ok', '/bruno_magalhaes']) {
      const html = (await a.inject({ method: 'GET', url: rota })).body;
      const bruto = JSON.stringify(blocosJsonLd(html));
      assert.doesNotMatch(bruto, /BreadcrumbList|#trilha|"breadcrumb"/, rota);
    }
    // /protocolo/:codigo e a página de erro passam rotaAtual '' (consultam banco: aqui direto no gerador)
    for (const rota of ['', '/', '/trabalhe-conosco/vagas', '/trabalhe-conosco/retorno', '/bruno_magalhaes', '/admin']) {
      const ld = JSON.parse(dadosEstruturados(rota, 'Título | Afirma Evias', 'x'));
      assert.doesNotMatch(JSON.stringify(ld), /BreadcrumbList|#trilha|"breadcrumb"/, `rota "${rota}"`);
      conferirTrilhas([ld], `rota "${rota}"`);
    }
  } finally {
    await a.close();
  }
});

test('trilhas esperadas: página institucional (2 níveis), serviço e vaga (3 níveis)', async () => {
  const a = await app();
  try {
    const trilhaDe = async (rota: string) => {
      const t = conferirTrilhas(blocosJsonLd((await a.inject({ method: 'GET', url: rota })).body), rota);
      assert.equal(t.length, 1, rota);
      return t[0].itemListElement.map((i: No) => [i.position, i.name, i.item]);
    };
    assert.deepEqual(await trilhaDe('/contato'), [[1, 'Início', `${BASE}/`], [2, 'Contato', `${BASE}/contato`]]);
    assert.deepEqual(await trilhaDe('/trabalhe-conosco'), [[1, 'Início', `${BASE}/`], [2, 'Trabalhe conosco', `${BASE}/trabalhe-conosco`]]);
    assert.deepEqual(await trilhaDe('/politica-de-privacidade'), [[1, 'Início', `${BASE}/`], [2, 'Política de privacidade', `${BASE}/politica-de-privacidade`]]);
    assert.deepEqual(await trilhaDe('/trabalhe-conosco/vagas/12'), [
      [1, 'Início', `${BASE}/`],
      [2, 'Trabalhe conosco', `${BASE}/trabalhe-conosco`],
      [3, 'Laboratorista de solos', `${BASE}/trabalhe-conosco/vagas/12`]
    ]);
    const servico = await trilhaDe('/servicos/ensaios-de-asfalto');
    assert.equal(servico.length, 3);
    assert.deepEqual(servico[1], [2, 'Serviços', `${BASE}/servicos`]);
  } finally {
    await a.close();
  }
});

test('vaga sem título reconhecível no <title> fica sem trilha, em vez de trilha quebrada', () => {
  const ld = JSON.parse(dadosEstruturados('/trabalhe-conosco/vagas/12', 'Outro formato', 'x'));
  assert.doesNotMatch(JSON.stringify(ld), /BreadcrumbList|"breadcrumb"/);
});
