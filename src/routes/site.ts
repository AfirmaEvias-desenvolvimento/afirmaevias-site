import type { FastifyInstance } from 'fastify';
import * as conteudo from '../content.js';
import { config } from '../config.js';
import { paginasDeServico, paginasDoServico } from '../servicos-paginas.js';

export async function rotasSite(app: FastifyInstance, opcoes: { vagasNoAr?: () => Promise<string[]> } = {}) {
  app.get('/', async (_req, reply) =>
    reply.view('pages/home', {
      titulo: 'Ensaios de Asfalto e Solos, Controle Tecnológico | Afirma Evias',
      descricao:
        'Laboratório de ensaios de asfalto, solos, agregados e concreto. Controle tecnológico, supervisão e projetos BIM de rodovias. Curitiba/PR e Marília/SP.',
      rotaAtual: '/',
      home: conteudo.home,
      indicadores: conteudo.indicadores,
      clientes: conteudo.clientes,
      notaClientes: conteudo.notaClientes,
      telasVitrine: conteudo.telasVitrine,
      aplicativo: conteudo.aplicativo
    })
  );

  app.get('/afirma-evias', async (_req, reply) =>
    reply.view('pages/sobre', {
      titulo: 'A Empresa: Engenharia Viária desde 2002 | Afirma Evias',
      descricao:
        'União da Afirma Engenharia (2002) com a E-vias (2016). 50 mil km de obras fiscalizadas e 700 contratos concluídos em controle tecnológico e projetos viários.',
      rotaAtual: '/afirma-evias',
      sobre: conteudo.sobre,
      indicadores: conteudo.indicadores
    })
  );

  app.get('/servicos', async (_req, reply) =>
    reply.view('pages/servicos', {
      titulo: 'Ensaios de Asfalto, Solos e Concreto, Sondagens | Afirma Evias',
      descricao:
        'Ensaios de asfalto (CAUQ, Marshall, Superpave, Hamburgo), solos, agregados, ligantes e concreto. Sondagens, laboratório móvel, FWD e projetos BIM.',
      rotaAtual: '/servicos',
      notaMarcas: conteudo.notaMarcas,
      // cada bloco ganha os links das páginas de detalhe (src/servicos-paginas.ts)
      servicos: conteudo.servicos.map((s) => ({ ...s, paginas: paginasDoServico(s.id) }))
    })
  );

  // /servicos/<serviço>: uma página por serviço, com o texto de /servicos e a lista de ensaios do laboratório
  for (const pagina of paginasDeServico) {
    app.get(pagina.rota, async (_req, reply) =>
      reply.view('pages/servico', {
        titulo: pagina.titulo,
        descricao: pagina.descricao,
        rotaAtual: pagina.rota,
        pagina,
        veja: pagina.veja.map((slug) => {
          const outra = paginasDeServico.find((p) => p.slug === slug);
          if (!outra) throw new Error(`servicos-paginas: "${slug}" não existe (veja de ${pagina.slug})`);
          return { nome: outra.nome, href: outra.rota };
        })
      })
    );
  }

  app.get('/aplicativo', async (_req, reply) =>
    reply.view('pages/aplicativo', {
      titulo: 'Aplicativo de Controle Tecnológico de Obras | Afirma Evias',
      descricao:
        'App que registra ensaios georreferenciados em campo, calcula dosagem de CBUQ e MRAF, emite alertas de não conformidade e gera relatórios em PDF e CSV.',
      rotaAtual: '/aplicativo',
      aplicativo: conteudo.aplicativo,
      telasVitrine: conteudo.telasVitrine
    })
  );

  app.get('/acreditacao-e-certificacao', async (_req, reply) =>
    reply.view('pages/acreditacao', {
      titulo: 'Certificação ISO 9001 e Comunicado ISO/IEC 17025 | Afirma Evias',
      descricao:
        'Sistema de gestão da qualidade certificado ISO 9001, política da qualidade e comunicado sobre a acreditação ISO/IEC 17025 do laboratório de ensaios.',
      rotaAtual: '/acreditacao-e-certificacao',
      acreditacao: conteudo.acreditacao
    })
  );

  app.get('/programa-de-integridade', async (_req, reply) =>
    reply.view('pages/integridade', {
      titulo: 'Programa de integridade | Afirma Evias',
      descricao:
        'Compliance, Código de Ética e Conduta e canal de denúncias anônimo e seguro operado por empresa independente.',
      rotaAtual: '/programa-de-integridade',
      integridade: conteudo.integridade,
      enviado: null,
      protocolo: null,
      erros: [],
      valores: {}
    })
  );

  app.get('/contato', async (_req, reply) =>
    reply.view('pages/contato', {
      titulo: 'Orçamento de Ensaios: Curitiba e Marília | Afirma Evias',
      descricao:
        'Peça orçamento de ensaios de asfalto e solos, controle tecnológico ou sondagem. (41) 3123-8550, WhatsApp (41) 98713-7780, comercial@afirmaevias.com.br.',
      rotaAtual: '/contato',
      enviado: false,
      erros: [],
      valores: {}
    })
  );

  app.get('/politica-de-privacidade', async (_req, reply) =>
    reply.view('pages/privacidade', {
      titulo: 'Política de privacidade | Afirma Evias',
      descricao: 'Como a Afirma Evias trata dados pessoais, nos termos da LGPD (Lei 13.709/2018).',
      rotaAtual: '/politica-de-privacidade',
      privacidade: conteudo.privacidade,
      cookies: conteudo.cookies
    })
  );

  app.get('/termos-de-uso', async (_req, reply) =>
    reply.view('pages/termos', {
      titulo: 'Termos de uso | Afirma Evias',
      descricao:
        'Condições de uso do site da Afirma Evias: responsabilidades, propriedade intelectual, uso dos formulários e canais oficiais de atendimento.',
      rotaAtual: '/termos-de-uso',
      termos: conteudo.termos
    })
  );

  app.get('/portal-do-titular', async (_req, reply) =>
    reply.view('pages/lgpd', {
      titulo: 'Portal do titular | Afirma Evias',
      descricao:
        'Exerça seus direitos de titular de dados pessoais previstos no art. 18 da LGPD. Resposta em até 15 dias com protocolo.',
      rotaAtual: '/portal-do-titular',
      tipos: conteudo.tiposSolicitacaoLgpd,
      enviado: null,
      protocolo: null,
      erros: [],
      valores: {}
    })
  );

  // Consulta de protocolo sem código (17/12/2026): o "Acompanhe o andamento" do portal do titular apontava para /protocolo/LGPD-,
  // que dava "não encontrado". Aqui só o formulário; com ?codigo= (navegador sem JavaScript) vai direto à consulta do protocolo.
  app.get('/protocolo', async (request, reply) => {
    const bruto = (request.query as Record<string, unknown> | undefined)?.codigo;
    const codigo = typeof bruto === 'string' ? bruto.trim().slice(0, 40) : '';
    if (codigo) return reply.redirect(`/protocolo/${encodeURIComponent(codigo)}`);
    reply.header('X-Robots-Tag', 'noindex');
    return reply.view('pages/protocolo', {
      titulo: 'Consultar protocolo | Afirma Evias',
      descricao: 'Acompanhe o andamento do seu protocolo.',
      rotaAtual: '',
      codigo: '',
      registro: null,
      tipo: '',
      consulta: true
    });
  });

  app.get('/acessibilidade', async (_req, reply) =>
    reply.view('pages/acessibilidade', {
      titulo: 'Declaração de acessibilidade | Afirma Evias',
      descricao:
        'O que foi verificado, o que ainda não foi e como relatar uma barreira de acessibilidade no site da Afirma Evias.',
      rotaAtual: '/acessibilidade',
      acessibilidade: conteudo.acessibilidade
    })
  );

  app.get('/robots.txt', async (_req, reply) => {
    reply.type('text/plain');
    return `User-agent: *\nAllow: /\nDisallow: /admin\nSitemap: ${
      config.siteUrl.replace(/\/$/, '')
    }/sitemap.xml\n`;
  });

  // RFC 9116: para quem achar uma falha saber a quem avisar. O contato é o e-mail do Encarregado (o mesmo da política de
  // privacidade); renovar o Expires até a data abaixo (hoje: 15/12/2027).
  app.get('/.well-known/security.txt', async (_req, reply) => {
    const base = config.siteUrl.replace(/\/$/, '');
    reply.type('text/plain; charset=utf-8').header('Cache-Control', 'public, max-age=86400');
    return [
      `Contact: mailto:${conteudo.empresa.emailEncarregado}`,
      'Expires: 2027-12-15T12:00:00.000Z',
      'Preferred-Languages: pt-BR, en',
      `Canonical: ${base}/.well-known/security.txt`,
      `Policy: ${base}/politica-de-privacidade`,
      ''
    ].join('\n');
  });

  app.get('/sitemap.xml', async (_req, reply) => {
    // vagas no ar do Trabalhe conosco (lidas do RH, com cache); sem o RH, só as páginas fixas
    const vagas = opcoes.vagasNoAr ? await opcoes.vagasNoAr().catch(() => [] as string[]) : [];
    const rotas = [
      '/',
      '/afirma-evias',
      '/servicos',
      ...paginasDeServico.map((p) => p.rota),
      '/aplicativo',
      '/acreditacao-e-certificacao',
      '/programa-de-integridade',
      '/trabalhe-conosco',
      '/contato',
      '/politica-de-privacidade',
      '/termos-de-uso',
      '/portal-do-titular',
      '/acessibilidade',
      ...vagas
    ];
    const base = config.siteUrl.replace(/\/$/, '');
    reply.type('application/xml');
    return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${rotas.map((rota) => `  <url><loc>${base}${rota}</loc></url>`).join('\n')}
</urlset>`;
  });
}
