// Páginas próprias de serviço (/servicos/<nome>): 200, title, H1, JSON-LD (Service + trilha), sitemap, links em /servicos
// e a regra de ouro (nada inventado: todo ensaio tem a fonte no Lab; sem menção a acreditação). Sem banco nem rede.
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
const { paginasDeServico } = await import('./servicos-paginas.js');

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
  await a.register(rotasSite);
  a.setErrorHandler((erro, _req, reply) => reply.code(500).type('text/plain').send(String(erro)));
  return a;
}

const desescapar = (s: string) => s.replace(/&#34;/g, '"').replace(/&amp;/g, '&').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>');
const texto = (html: string) => desescapar(html.replace(/<script[\s\S]*?<\/script>/g, ' ').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' '));

const ROTAS_ESPERADAS = [
  '/servicos/ensaios-de-asfalto',
  '/servicos/ensaios-de-solos-e-agregados',
  '/servicos/ensaios-de-ligantes-asfalticos',
  '/servicos/ensaios-de-concreto',
  '/servicos/sondagens',
  '/servicos/controle-tecnologico',
  '/servicos/laboratorio-movel',
  '/servicos/levantamentos-de-pavimento',
  '/servicos/projetos-rodoviarios-bim',
  '/servicos/cadastro-rodoviario'
];

test('as dez páginas de serviço existem nos endereços do guia', () => {
  assert.deepEqual(paginasDeServico.map((p) => p.rota), ROTAS_ESPERADAS);
});

test('cada página de serviço: 200, title, description, canonical, um H1 com o termo de busca e chamada para orçamento', async () => {
  const a = await app();
  try {
    for (const p of paginasDeServico) {
      const r = await a.inject({ method: 'GET', url: p.rota });
      assert.equal(r.statusCode, 200, p.rota);
      const h = r.body;
      assert.equal(desescapar(/<title>([^<]*)<\/title>/.exec(h)![1]), p.titulo, p.rota);
      assert.ok(p.titulo.length <= 80, `${p.rota}: título com ${p.titulo.length} caracteres`);
      assert.ok(p.descricao.length >= 80 && p.descricao.length <= 175, `${p.rota}: descrição com ${p.descricao.length} caracteres`);
      assert.equal(desescapar(/<meta name="description" content="([^"]*)">/.exec(h)![1]), p.descricao, p.rota);
      assert.equal(/<link rel="canonical" href="([^"]*)">/.exec(h)![1], `https://afirmaevias.com.br${p.rota}`, p.rota);
      assert.equal(/<meta property="og:url" content="([^"]*)">/.exec(h)![1], `https://afirmaevias.com.br${p.rota}`, p.rota);
      assert.equal([...h.matchAll(/<h1[ >]/g)].length, 1, `${p.rota}: um H1 só`);
      const h1 = texto(/<h1[^>]*>([\s\S]*?)<\/h1>/.exec(h)![1]).trim();
      assert.equal(h1, p.h1, p.rota);
      assert.match(h, /href="\/contato">Pedir orçamento</, p.rota);
      assert.match(h, new RegExp(`href="https://wa\\.me/${conteudo.empresa.whatsapp}"`), p.rota);
      assert.match(h, /<form class="formulario" method="post" action="\/contato"/, p.rota);
      assert.match(h, /<link rel="preload" href="\/img\/obra-pavimentacao\.webp"/, `${p.rota}: foto do herói pré-carregada`);
    }
    // o termo de busca de cada página está no H1, no título e no texto
    const h1s = Object.fromEntries(paginasDeServico.map((p) => [p.slug, p.h1.toLowerCase()]));
    assert.match(h1s['ensaios-de-asfalto'], /ensaios de asfalto/);
    assert.match(h1s['ensaios-de-solos-e-agregados'], /ensaios de solos/);
    assert.match(h1s['ensaios-de-ligantes-asfalticos'], /ensaios de ligantes asfálticos/);
    assert.match(h1s['ensaios-de-concreto'], /ensaios de concreto/);
  } finally {
    await a.close();
  }
});

test('páginas de ensaio: a lista traz nome e norma de cada ensaio, e os ensaios do Lab que o dono citou estão lá', async () => {
  const a = await app();
  try {
    const corpo = async (rota: string) => texto((await a.inject({ method: 'GET', url: rota })).body);
    const asfalto = await corpo('/servicos/ensaios-de-asfalto');
    for (const termo of ['Estabilidade e fluência Marshall', 'DNIT 447/2024-ME', 'Dano por umidade induzida', 'DNIT 180/2018-ME', 'Módulo de resiliência', 'DNIT 135/2018-ME', 'Flow Number', 'DNIT 184/2018-ME', 'Hamburgo', 'AASHTO T 324', 'Vida de fadiga', 'DNIT 183/2018-ME', 'IDEAL-CT', 'ASTM D8225-19', 'Teor de ligante', 'Schellenberg', 'Grau de compactação', 'Rice'])
      assert.ok(asfalto.includes(termo), `asfalto: falta "${termo}"`);
    const solos = await corpo('/servicos/ensaios-de-solos-e-agregados');
    for (const termo of ['Compactação de solos', 'ABNT NBR 7182/2025', 'ISC, CBR', 'ABNT NBR 9895/2025', 'Limite de liquidez', 'Limite de plasticidade', 'sedimentação', 'Equivalente de areia', 'Abrasão Los Angeles', 'DNIT 451/2024-ME', 'Lamelaridade', 'Partículas fraturadas', 'Partículas achatadas e alongadas', 'azul de metileno', 'Teor de argila', 'pulverulentos', 'Durabilidade', 'DNIT 412/2025-ME'])
      assert.ok(solos.includes(termo), `solos e agregados: falta "${termo}"`);
    const ligantes = await corpo('/servicos/ensaios-de-ligantes-asfalticos');
    for (const termo of ['ABNT NBR 6576:2007', 'ABNT NBR 6560:2016', 'ABNT NBR 15184:2021', 'Resolução ANP nº 897/2022', 'Abson', 'Emulsão asfáltica', 'ABNT NBR 15086:2022'])
      assert.ok(ligantes.includes(termo), `ligantes: falta "${termo}"`);
    const concreto = await corpo('/servicos/ensaios-de-concreto');
    assert.ok(concreto.includes('ABNT NBR 5739:2018'));
  } finally {
    await a.close();
  }
});

test('regra de ouro: todo ensaio tem a fonte no Lab, e nenhuma página fala de acreditação', async () => {
  for (const p of paginasDeServico) {
    for (const g of p.grupos ?? []) {
      assert.ok(g.ensaios.length > 0, `${p.slug}: grupo vazio`);
      for (const e of g.ensaios) assert.ok(e.fonte && e.nome, `${p.slug}: ensaio sem nome ou sem fonte`);
    }
    assert.ok((p.grupos?.length ?? 0) + (p.itens?.length ?? 0) + (p.gruposDeTexto?.length ?? 0) > 0, `${p.slug}: página sem conteúdo`);
  }
  const a = await app();
  try {
    for (const p of paginasDeServico) {
      const t = texto((await a.inject({ method: 'GET', url: p.rota })).body);
      // o rodapé e o menu do site têm o link "Acreditação"; o corpo da página não deve afirmar nada sobre isso
      const principal = t.slice(t.indexOf(p.h1));
      assert.doesNotMatch(principal.slice(0, principal.indexOf('Veja também')), /acredita/i, p.rota);
    }
  } finally {
    await a.close();
  }
});

test('JSON-LD de cada página de serviço: Service com provider na Organization e trilha Início > Serviços > página', async () => {
  const a = await app();
  try {
    for (const p of paginasDeServico) {
      const h = (await a.inject({ method: 'GET', url: p.rota })).body;
      const blocos = [...h.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)];
      assert.equal(blocos.length, 1, p.rota);
      const grafo: any[] = JSON.parse(blocos[0][1])['@graph'];
      const org = grafo.find((n) => n['@type'] === 'Organization');
      assert.equal(org['@id'], 'https://afirmaevias.com.br/#organizacao');
      const servico = grafo.find((n) => n['@type'] === 'Service');
      assert.ok(servico, p.rota);
      assert.equal(servico.url, `https://afirmaevias.com.br${p.rota}`);
      assert.equal(servico.name, p.h1);
      assert.deepEqual(servico.provider, { '@id': org['@id'] });
      const trilha = grafo.find((n) => n['@type'] === 'BreadcrumbList');
      assert.deepEqual(
        trilha.itemListElement.map((i: any) => [i.position, i.name, i.item]),
        [
          [1, 'Início', 'https://afirmaevias.com.br/'],
          [2, 'Serviços', 'https://afirmaevias.com.br/servicos'],
          [3, p.nome, `https://afirmaevias.com.br${p.rota}`]
        ],
        p.rota
      );
    }
  } finally {
    await a.close();
  }
});

test('/sitemap.xml lista as dez páginas e /servicos aponta para cada uma', async () => {
  const a = await app();
  try {
    const mapa = (await a.inject({ method: 'GET', url: '/sitemap.xml' })).body;
    for (const rota of ROTAS_ESPERADAS) assert.match(mapa, new RegExp(`<loc>https://afirmaevias\\.com\\.br${rota}</loc>`), rota);
    const servicos = (await a.inject({ method: 'GET', url: '/servicos' })).body;
    for (const rota of ROTAS_ESPERADAS) assert.match(servicos, new RegExp(`<a href="${rota}">`), `/servicos sem link para ${rota}`);
    // o catálogo do JSON-LD da home também aponta para as páginas novas
    const home = (await a.inject({ method: 'GET', url: '/' })).body;
    for (const rota of ROTAS_ESPERADAS) assert.ok(home.includes(`https://afirmaevias.com.br${rota}`), `catálogo da home sem ${rota}`);
  } finally {
    await a.close();
  }
});
