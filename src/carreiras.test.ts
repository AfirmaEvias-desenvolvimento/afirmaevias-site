// Trabalhe conosco (01/12/2026): o cliente que lê as vagas do RH (lista branca, cache, RH fora do ar) e as páginas reais
// (mesmas views e contexto do server.ts), com um RH falso. Nada de banco nem rede.
import { test } from 'vitest';
import assert from 'node:assert/strict';
import path from 'node:path';
import Fastify from 'fastify';
import view from '@fastify/view';
import ejs from 'ejs';
process.env.DATABASE_URL ??= 'postgres://sem-uso:sem-uso@127.0.0.1:1/sem-uso'; // config.ts exige a variável; nada conecta
const { config, origemRh } = await import('./config.js');
const conteudo = await import('./content.js');
const { asset } = await import('./assets.js');
const { dadosEstruturados } = await import('./seo.js');
const { linhasDeTitulo } = await import('./utils.js');
const { cabecalhosDeSeguranca } = await import('./cabecalhos.js');
const { rotasCarreiras } = await import('./routes/carreiras.js');
const { rotasSite } = await import('./routes/site.js');
const { naoEncontrado } = await import('./nao-encontrado.js');
const c = await import('./carreiras.js');

const RH = 'https://rh.teste.invalid';
const AREA = '6f1c2f4e-7d0a-4a43-9d7e-0f3c5b8a1e21';
const vagaRh = (extra: Record<string, unknown> = {}) => ({
  codigo: 12,
  titulo: 'Laboratorista de solos',
  area: 'Laboratório',
  local: 'Curitiba',
  uf: 'PR',
  tipo_vinculo: 'efetivo',
  tipo_vinculo_rotulo: 'Efetivo (CLT)',
  modalidade: 'presencial',
  modalidade_rotulo: 'Presencial',
  publicada_em: '2026-12-01',
  inscricoes_ate: '2026-12-31',
  descricao: 'Ensaios de solo e concreto em obras rodoviárias.',
  responsabilidades: '- Executar ensaios\n- Registrar resultados',
  requisitos: 'Curso técnico em edificações.',
  diferenciais: null,
  ...extra
});
const respostaRh = (extra: Record<string, unknown> = {}) => ({
  vagas: [vagaRh(), vagaRh({ codigo: 13, titulo: 'Topógrafo', area: 'Topografia', local: 'Marília', uf: 'SP' })],
  areas: [{ id: AREA, nome: 'Laboratório e controle tecnológico', cargos: ['Laboratorista', 'Auxiliar de laboratório'] }],
  aviso_candidatos: { versao: '2026-12-01', caminho: '/privacidade/candidatos' },
  curriculo: { tipos: ['pdf'], tamanho_maximo: 5 * 1024 * 1024 },
  ...extra
});
const fetchFalso = (corpo: unknown, status = 200) =>
  (async () => ({ ok: status < 300, status, json: async () => corpo })) as unknown as typeof fetch;
const clienteFixo = (dados: Awaited<ReturnType<ReturnType<typeof c.criarClienteCarreiras>['buscar']>>) => ({ buscar: async () => dados });

async function app(cliente: { buscar: () => Promise<any> }, rhUrl = RH) {
  const a = Fastify();
  await a.register(view, {
    engine: { ejs },
    root: path.resolve(process.cwd(), 'src/views'),
    viewExt: 'ejs',
    defaultContext: {
      siteUrl: config.siteUrl,
      portalClienteUrl: config.portalClienteUrl,
      navegacao: conteudo.navegacao,
      empresa: conteudo.empresa,
      cookiesCategorias: conteudo.cookies.categorias,
      heroiPorRota: conteudo.heroiPorRota,
      asset,
      dadosEstruturados,
      linhas: linhasDeTitulo
    }
  });
  cabecalhosDeSeguranca(a, false, { origemRh: rhUrl });
  await a.register(rotasSite, { vagasNoAr: async () => (await cliente.buscar()).vagas.map((v: any) => `/trabalhe-conosco/vagas/${v.codigo}`) });
  await a.register(rotasCarreiras, { cliente, rhUrl, siteUrl: 'https://www.site.invalid' });
  a.setNotFoundHandler(naoEncontrado);
  a.setErrorHandler((erro, _req, reply) => reply.code(500).type('text/plain').send(String(erro)));
  return a;
}
const comVagas = async (extra: Record<string, unknown> = {}) => ({ disponivel: true, ...c.lerCarreiras(respostaRh(extra)) });

// ---------------------------------------------------------------- cliente do RH

test('lerCarreiras: só os campos conhecidos; item fora do formato é descartado', () => {
  const r = c.lerCarreiras(
    respostaRh({
      vagas: [
        vagaRh({ salario: 9000, gestor: 'Gestor Fictício', vacancy_id: 'interno' }),
        vagaRh({ codigo: 'x' }),
        vagaRh({ codigo: 14, tipo_vinculo: 'outro' }),
        vagaRh({ codigo: 15, inscricoes_ate: 'amanhã' }),
        vagaRh({ codigo: 16, titulo: '' })
      ],
      areas: [{ id: 'nao-uuid', nome: 'X' }, { id: AREA, nome: 'Área', cargos: ['A', 7, '', 'B'], extra: 1 }]
    })
  );
  assert.equal(r.vagas.length, 1);
  assert.deepEqual(Object.keys(r.vagas[0]).sort(), [
    'area', 'codigo', 'descricao', 'diferenciais', 'inscricoesAte', 'local', 'modalidade', 'modalidadeRotulo', 'publicadaEm', 'requisitos', 'responsabilidades', 'tipoVinculo', 'tipoVinculoRotulo', 'titulo', 'uf'
  ].sort());
  assert.doesNotMatch(JSON.stringify(r), /9000|Gestor Fictício|interno/);
  assert.deepEqual(r.areas, [{ id: AREA, nome: 'Área', cargos: ['A', 'B'] }]);
  assert.equal(r.avisoVersao, '2026-12-01');
  assert.equal(r.curriculoMb, 5);
});

test('cliente: cache de 60 s, última leitura boa com o RH fora do ar e indisponível sem URL', async () => {
  let chamadas = 0;
  let falhar = false;
  const fetch = (async (url: string) => {
    chamadas++;
    assert.equal(url, `${RH}/api/publico/carreiras`);
    if (falhar) throw new Error('fora do ar');
    return { ok: true, status: 200, json: async () => respostaRh() };
  }) as unknown as typeof globalThis.fetch;
  const motivos: string[] = [];
  const cli = c.criarClienteCarreiras({ url: RH, fetch, aoFalhar: (m) => motivos.push(m) });
  assert.equal((await cli.buscar(0)).vagas.length, 2);
  await cli.buscar(30_000);
  assert.equal(chamadas, 1);
  falhar = true;
  const velho = await cli.buscar(61_000);
  assert.equal(velho.disponivel, true);
  assert.equal(velho.vagas.length, 2);
  assert.equal(motivos.length, 1);
  const vencido = await cli.buscar(40 * 60_000);
  assert.equal(vencido.disponivel, false);
  assert.equal((await c.criarClienteCarreiras({ url: '', fetch }).buscar()).disponivel, false);
  const erroHttp = await c.criarClienteCarreiras({ url: RH, fetch: fetchFalso({}, 503) }).buscar();
  assert.equal(erroHttp.disponivel, false);
});

test('RH_PUBLICO_URL: https; http só localhost fora de produção; vazia desliga; produção tem padrão', () => {
  assert.equal(origemRh(undefined, true), 'https://rh.afirmaevias.com.br');
  assert.equal(origemRh(undefined, false), '');
  assert.equal(origemRh('', true), '');
  assert.equal(origemRh('https://sae-rh.up.railway.app/qualquer', true), 'https://sae-rh.up.railway.app');
  assert.equal(origemRh('http://localhost:3400', false), 'http://localhost:3400');
  assert.equal(origemRh('http://localhost:3400', true), '');
  assert.equal(origemRh('http://rh.invalid', false), '');
  assert.equal(origemRh('lixo', true), '');
});

test('texto do RH vira parágrafos e listas; filtros e JSON-LD sem quebrar o <script>', () => {
  assert.deepEqual(c.blocos('Intro\n- um\n• dois\n\nFim'), [
    { tipo: 'p', texto: 'Intro' },
    { tipo: 'lista', itens: ['um', 'dois'] },
    { tipo: 'p', texto: 'Fim' }
  ]);
  assert.equal(c.dataBR('2026-12-31'), '31/12/2026');
  const vagas = c.lerCarreiras(respostaRh()).vagas;
  assert.deepEqual(c.opcoesFiltro(vagas), { areas: ['Laboratório', 'Topografia'], locais: ['Curitiba/PR', 'Marília/SP'] });
  assert.equal(c.filtrarVagas(vagas, { local: 'Marília/SP' }).length, 1);
  const ld = c.jobPosting({ ...vagas[0], titulo: '</script><script>alert(1)</script>' }, { siteUrl: 'https://s.invalid', empresa: { nome: 'Afirma Evias', logo: 'x' } });
  assert.doesNotMatch(ld, /<\/script>/);
  assert.equal(JSON.parse(ld).employmentType, 'FULL_TIME');
});

// ---------------------------------------------------------------- páginas

test('/trabalhe-conosco: texto, vagas com filtro por área e local, banco de talentos com o formulário para o RH', async () => {
  const a = await app(clienteFixo(await comVagas()));
  try {
    const r = await a.inject({ method: 'GET', url: '/trabalhe-conosco' });
    assert.equal(r.statusCode, 200);
    const h = r.body;
    assert.match(h, /Trabalhar na Afirma Evias/);
    assert.match(h, /id="vagas"/);
    assert.match(h, /href="\/trabalhe-conosco\/vagas\/12"/);
    assert.match(h, /Inscrições até 31\/12\/2026/);
    assert.match(h, /<option value="Topografia">Topografia<\/option>/);
    assert.match(h, /<option value="Marília\/SP">/);
    assert.match(h, new RegExp(`action="${RH}/api/publico/candidaturas"`));
    assert.match(h, /name="tipo" value="banco"/);
    assert.match(h, new RegExp(`<option value="${AREA}" data-cargos="\\[&#34;Laboratorista&#34;,&#34;Auxiliar de laboratório&#34;\\]">`));
    assert.match(h, new RegExp(`href="${RH}/privacidade/candidatos"`));
    assert.match(h, /name="site_url" tabindex="-1"/); // isca
    assert.match(h, /name="aceite" value="sim" required/);
    assert.match(h, /accept="\.pdf,application\/pdf" data-limite-mb="5"/);
    assert.match(h, /\/js\/carreiras\.js\?v=/);
    // menu do topo com o item novo
    assert.match(h, /<a href="\/trabalhe-conosco" class="navegacao__link is-atual" aria-current="page">Trabalhe conosco<\/a>/);
    // CSP: o RH só nas páginas de carreiras
    const csp = String(r.headers['content-security-policy']);
    assert.match(csp, new RegExp(`connect-src 'self' ${RH};`));
    assert.match(csp, new RegExp(`form-action 'self' ${RH};`));
    const outra = await a.inject({ method: 'GET', url: '/contato' });
    assert.doesNotMatch(String(outra.headers['content-security-policy']), /rh\.teste\.invalid/);

    const filtrada = await a.inject({ method: 'GET', url: '/trabalhe-conosco?area=Topografia' });
    assert.match(filtrada.body, /1 vaga\s+com esse filtro/);
    assert.match(filtrada.body, /data-area="Laboratório" data-local="Curitiba\/PR" hidden/);
    assert.match(filtrada.body, /<option value="Topografia" selected>/);
  } finally {
    await a.close();
  }
});

test('sem vaga publicada: só o banco de talentos; RH fora do ar: aviso e nenhum formulário', async () => {
  const semVagas = await app(clienteFixo(await comVagas({ vagas: [] })));
  try {
    const h = (await semVagas.inject({ method: 'GET', url: '/trabalhe-conosco' })).body;
    assert.doesNotMatch(h, /id="vagas"/);
    assert.match(h, /No momento não há vagas abertas/);
    assert.match(h, /id="banco-de-talentos"/);
    assert.match(h, /name="tipo" value="banco"/);
  } finally {
    await semVagas.close();
  }
  const fora = await app(clienteFixo(c.INDISPONIVEL));
  try {
    const h = (await fora.inject({ method: 'GET', url: '/trabalhe-conosco' })).body;
    assert.match(h, /Não conseguimos carregar as vagas agora/);
    assert.doesNotMatch(h, /<form class="formulario formulario--candidatura"/);
  } finally {
    await fora.close();
  }
  const semRh = await app(clienteFixo(await comVagas()), '');
  try {
    const h = (await semRh.inject({ method: 'GET', url: '/trabalhe-conosco' })).body;
    assert.doesNotMatch(h, /formulario--candidatura/);
  } finally {
    await semRh.close();
  }
});

test('página da vaga: seções, Candidatar-se, formulário da vaga, JSON-LD e texto do RH sempre escapado', async () => {
  const dados = await comVagas({
    vagas: [vagaRh({ titulo: 'Técnico <img src=x onerror=alert(1)>', diferenciais: 'CNH B\n- Disponibilidade para viagens' })]
  });
  const a = await app(clienteFixo(dados));
  try {
    for (const url of ['/trabalhe-conosco/vagas/12', '/trabalhe-conosco/vagas/12-tecnico']) {
      const r = await a.inject({ method: 'GET', url });
      assert.equal(r.statusCode, 200, url);
      const h = r.body;
      assert.doesNotMatch(h, /<img src=x/);
      assert.match(h, /Técnico &lt;img src=x onerror=alert\(1\)&gt;/);
      for (const secao of ['Sobre a vaga', 'Responsabilidades', 'Requisitos', 'Diferenciais', 'Etapas do processo']) assert.match(h, new RegExp(secao));
      assert.match(h, /<li>Executar ensaios<\/li>/);
      assert.match(h, /href="#candidatura">Candidatar-se/);
      assert.match(h, /name="tipo" value="vaga"/);
      assert.match(h, /name="vaga" value="12"/);
      assert.match(h, /"@type":"JobPosting"/);
      assert.match(h, /class="navegacao__link is-atual">Trabalhe conosco/); // subpágina marca o menu
      assert.match(String(r.headers['content-security-policy']), /connect-src 'self' https:\/\/rh\.teste\.invalid/);
    }
    for (const url of ['/trabalhe-conosco/vagas/999', '/trabalhe-conosco/vagas/abc', '/trabalhe-conosco/vagas/12x']) {
      const r = await a.inject({ method: 'GET', url });
      assert.equal(r.statusCode, 404, url);
      assert.match(r.body, /Esta vaga não está/);
      assert.match(r.body, /noindex/);
    }
  } finally {
    await a.close();
  }
});

test('endereço antigo, volta sem JavaScript e sitemap', async () => {
  const a = await app(clienteFixo(await comVagas()));
  try {
    const antigo = await a.inject({ method: 'GET', url: '/trabalhe-com-a-gente' });
    assert.equal(antigo.statusCode, 301);
    assert.equal(antigo.headers.location, '/trabalhe-conosco');
    const post = await a.inject({ method: 'POST', url: '/trabalhe-com-a-gente' });
    assert.equal(post.statusCode, 303);
    const ok = await a.inject({ method: 'GET', url: '/trabalhe-conosco/retorno?r=ok-banco' });
    assert.equal(ok.statusCode, 200);
    assert.match(ok.body, /Cadastro recebido/);
    assert.match(ok.body, /noindex/);
    const encerrada = await a.inject({ method: 'GET', url: '/trabalhe-conosco/retorno?r=vaga-encerrada' });
    assert.equal(encerrada.statusCode, 400);
    assert.match(encerrada.body, /Cadastrar no banco de talentos/);
    const lixo = await a.inject({ method: 'GET', url: '/trabalhe-conosco/retorno?r=%3Cscript%3E' });
    assert.match(lixo.body, /Não deu para enviar/);
    assert.doesNotMatch(lixo.body, /<script>/);
    const mapa = await a.inject({ method: 'GET', url: '/sitemap.xml' });
    assert.match(mapa.body, /\/trabalhe-conosco<\/loc>/);
    assert.match(mapa.body, /\/trabalhe-conosco\/vagas\/13<\/loc>/);
    assert.doesNotMatch(mapa.body, /trabalhe-com-a-gente/);
  } finally {
    await a.close();
  }
});

test('o "Trabalhe conosco" está no menu do topo e no rodapé', async () => {
  assert.ok(conteudo.navegacao.some((i) => i.href === '/trabalhe-conosco' && i.rotulo === 'Trabalhe conosco'));
  const a = await app(clienteFixo(await comVagas()));
  try {
    const h = (await a.inject({ method: 'GET', url: '/' })).body;
    assert.match(h, /class="navegacao__link ">Trabalhe conosco<\/a>/);
    assert.match(h, /<li><a href="\/trabalhe-conosco">Trabalhe conosco<\/a><\/li>/);
  } finally {
    await a.close();
  }
});
