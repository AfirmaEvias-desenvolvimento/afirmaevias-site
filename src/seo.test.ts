// SEO (07/12/2026): título e descrição próprios em cada página e dados estruturados (JSON-LD) válidos.
// Páginas reais, com as mesmas views e o mesmo contexto padrão do server.ts; nada de banco nem rede.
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
const c = await import('./carreiras.js');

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
  const dados = { disponivel: false, ...c.lerCarreiras({ vagas: [], areas: [] }) };
  await a.register(rotasSite);
  await a.register(rotasCarreiras, { cliente: { buscar: async () => dados }, rhUrl: '', siteUrl: config.siteUrl });
  a.setErrorHandler((erro, _req, reply) => reply.code(500).type('text/plain').send(String(erro)));
  return a;
}

const desescapar = (s: string) => s.replace(/&#34;/g, '"').replace(/&amp;/g, '&').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>');
const pegar = (html: string, re: RegExp) => {
  const m = re.exec(html);
  assert.ok(m, `não achei ${re}`);
  return desescapar(m[1]);
};

const PAGINAS: { rota: string; titulo: string; descricao: RegExp }[] = [
  { rota: '/', titulo: 'Ensaios de Asfalto e Solos, Controle Tecnológico | Afirma Evias', descricao: /^Laboratório de ensaios de asfalto, solos, agregados e concreto\./ },
  { rota: '/servicos', titulo: 'Ensaios de Asfalto, Solos e Concreto, Sondagens | Afirma Evias', descricao: /^Ensaios de asfalto \(CAUQ, Marshall, Superpave, Hamburgo\)/ },
  { rota: '/afirma-evias', titulo: 'A Empresa: Engenharia Viária desde 2002 | Afirma Evias', descricao: /^União da Afirma Engenharia \(2002\) com a E-vias \(2016\)/ },
  { rota: '/aplicativo', titulo: 'Aplicativo de Controle Tecnológico de Obras | Afirma Evias', descricao: /^App que registra ensaios georreferenciados em campo/ },
  { rota: '/acreditacao-e-certificacao', titulo: 'Certificação ISO 9001 e Comunicado ISO/IEC 17025 | Afirma Evias', descricao: /^Sistema de gestão da qualidade certificado ISO 9001/ },
  { rota: '/contato', titulo: 'Orçamento de Ensaios: Curitiba e Marília | Afirma Evias', descricao: /\(41\) 3123-8550, WhatsApp \(41\) 98713-7780, comercial@afirmaevias\.com\.br\.$/ },
  { rota: '/trabalhe-conosco', titulo: 'Trabalhe Conosco: Vagas em Engenharia Viária | Afirma Evias', descricao: /^Vagas em engenharia viária, supervisão de obras, laboratório e controle tecnológico\./ }
];

test('cada página tem title, description, canonical e og coerentes, sem meta keywords', async () => {
  const a = await app();
  try {
    for (const p of PAGINAS) {
      const r = await a.inject({ method: 'GET', url: p.rota });
      assert.equal(r.statusCode, 200, p.rota);
      const h = r.body;
      assert.equal(pegar(h, /<title>([^<]*)<\/title>/), p.titulo, p.rota);
      const desc = pegar(h, /<meta name="description" content="([^"]*)">/);
      assert.match(desc, p.descricao, p.rota);
      assert.ok(desc.length <= 175, `${p.rota}: descrição com ${desc.length} caracteres`);
      assert.equal(pegar(h, /<meta property="og:title" content="([^"]*)">/), p.titulo, p.rota);
      assert.equal(pegar(h, /<meta property="og:description" content="([^"]*)">/), desc, p.rota);
      const url = `https://afirmaevias.com.br${p.rota}`;
      assert.equal(pegar(h, /<link rel="canonical" href="([^"]*)">/), url, p.rota);
      assert.equal(pegar(h, /<meta property="og:url" content="([^"]*)">/), url, p.rota);
      assert.doesNotMatch(h, /name="keywords"/i, p.rota);
    }
  } finally {
    await a.close();
  }
});

test('/trabalhe-conosco: o título e a descrição não citam vaga nenhuma', async () => {
  const a = await app();
  try {
    const h = (await a.inject({ method: 'GET', url: '/trabalhe-conosco' })).body;
    const titulo = pegar(h, /<title>([^<]*)<\/title>/);
    const desc = pegar(h, /<meta name="description" content="([^"]*)">/);
    assert.doesNotMatch(titulo + desc, /laboratorista|inspetor|topógrafo|auxiliar/i);
  } finally {
    await a.close();
  }
});

function jsonLd(html: string) {
  const blocos = [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)];
  assert.equal(blocos.length, 1, 'um único bloco JSON-LD');
  return JSON.parse(blocos[0][1]);
}

test('home: JSON-LD válido com Organization (url da raiz), os dois escritórios e o WebSite', async () => {
  const a = await app();
  try {
    const h = (await a.inject({ method: 'GET', url: '/' })).body;
    const ld = jsonLd(h);
    assert.equal(ld['@context'], 'https://schema.org');
    const grafo: any[] = ld['@graph'];
    const org = grafo.find((n) => n['@type'] === 'Organization');
    assert.ok(org);
    assert.equal(org.url, 'https://afirmaevias.com.br/');
    assert.equal(org['@id'], 'https://afirmaevias.com.br/#organizacao');
    assert.equal(org.name, 'Afirma Evias');
    assert.equal(org.logo, 'https://afirmaevias.com.br/img/logo-horizontal-escuro.png');
    assert.equal(org.telephone, '+55-41-3123-8550');
    assert.equal(org.email, 'comercial@afirmaevias.com.br');
    assert.equal(org.taxID, '05.205.684/0001-81');
    assert.deepEqual(org.sameAs, [conteudo.empresa.linkedin, conteudo.empresa.instagram]);
    assert.ok(org.knowsAbout.includes('ensaio de asfalto'));
    assert.ok(org.hasOfferCatalog.itemListElement.length >= 10);

    const escritorios = grafo.filter((n) => n['@type'] === 'ProfessionalService');
    assert.deepEqual(escritorios.map((e) => e['@id']), ['https://afirmaevias.com.br/#curitiba', 'https://afirmaevias.com.br/#marilia']);
    assert.deepEqual(org.department, [{ '@id': escritorios[0]['@id'] }, { '@id': escritorios[1]['@id'] }]);
    assert.equal(escritorios[0].address.postalCode, '80230-070');
    assert.equal(escritorios[0].address.streetAddress, 'R. Baltazar Carrasco dos Reis, 2345 - Rebouças');
    assert.equal(escritorios[1].address.addressLocality, 'Marília');
    assert.equal(escritorios[1].address.postalCode, '17512-043');
    assert.equal(escritorios[1].address.streetAddress, 'R. Benedito Alves Delfino, 1527 - Distrito Industrial');

    const site = grafo.find((n) => n['@type'] === 'WebSite');
    assert.equal(site.url, 'https://afirmaevias.com.br/');
    assert.deepEqual(site.publisher, { '@id': 'https://afirmaevias.com.br/#organizacao' });
  } finally {
    await a.close();
  }
});

test('JSON-LD: /servicos e /contato levam o bloco completo; as outras páginas, o Organization enxuto; "<" nunca vaza', async () => {
  const a = await app();
  try {
    for (const rota of ['/servicos', '/contato']) {
      const grafo: any[] = jsonLd((await a.inject({ method: 'GET', url: rota })).body)['@graph'];
      assert.equal(grafo.filter((n) => n['@type'] === 'ProfessionalService').length, 2, rota);
      assert.equal(grafo.find((n) => n['@type'] === 'Organization').url, 'https://afirmaevias.com.br/', rota);
    }
    for (const rota of ['/afirma-evias', '/aplicativo', '/trabalhe-conosco']) {
      const h = (await a.inject({ method: 'GET', url: rota })).body;
      const grafo: any[] = jsonLd(h)['@graph'];
      assert.equal(grafo.filter((n) => n['@type'] === 'ProfessionalService').length, 0, rota);
      assert.ok(grafo.find((n) => n['@type'] === 'Organization'), rota);
    }
    const bruto = dadosEstruturados('/', '</script><script>alert(1)</script>', 'x');
    assert.doesNotMatch(bruto, /</);
    assert.equal(JSON.parse(bruto)['@graph'].find((n: any) => n['@type'] === 'WebPage').name, '</script><script>alert(1)</script>');
  } finally {
    await a.close();
  }
});
