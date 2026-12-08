// Dados estruturados (JSON-LD). O site nao tinha nenhum: para uma empresa com
// dois enderecos fisicos, CNPJ e certificacao, o bloco Organization e o minimo
// que o Google usa para montar o painel de conhecimento e o resultado rico.
import { config } from './config.js';
import * as conteudo from './content.js';
import { paginaDeServicoPorRota } from './servicos-paginas.js';

const base = config.siteUrl.replace(/\/$/, '');

// o CEP mora no fim da linha 2 ("Bairro — Cidade/UF, 00000-000")
function cep(linha: string) {
  return linha.match(/\d{5}-\d{3}/)?.[0];
}

// "(41) 3123-8550" -> "+55-41-3123-8550" (mesmo número do tel: da página de contato)
function telefoneInternacional(numero: string) {
  const d = numero.replace(/[^0-9]/g, '');
  return `+55-${d.slice(0, 2)}-${d.slice(2, -4)}-${d.slice(-4)}`;
}
const telefoneFixo = telefoneInternacional(conteudo.empresa.telefoneFixo);
const telefoneCelular = telefoneInternacional(conteudo.empresa.telefoneCelular);

const enderecos = conteudo.empresa.enderecos.map((endereco) => ({
  '@type': 'PostalAddress',
  streetAddress: endereco.linha1,
  addressLocality: endereco.cidade,
  addressRegion: endereco.uf,
  postalCode: cep(endereco.linha2),
  addressCountry: 'BR'
}));

const organizacao = {
  '@type': 'Organization',
  '@id': `${base}/#organizacao`,
  name: conteudo.empresa.nome,
  legalName: conteudo.empresa.razaoSocial,
  taxID: conteudo.empresa.cnpj,
  url: `${base}/`,
  logo: `${base}/img/logo-horizontal-escuro.png`,
  image: `${base}/img/og.jpg`,
  email: conteudo.empresa.email,
  telephone: telefoneFixo,
  address: enderecos,
  sameAs: [conteudo.empresa.linkedin, conteudo.empresa.instagram],
  contactPoint: [
    {
      '@type': 'ContactPoint',
      contactType: 'comercial',
      email: conteudo.empresa.email,
      telephone: telefoneFixo,
      availableLanguage: 'pt-BR'
    },
    {
      '@type': 'ContactPoint',
      contactType: 'privacidade',
      email: conteudo.empresa.emailEncarregado,
      availableLanguage: 'pt-BR'
    }
  ]
};

const site = {
  '@type': 'WebSite',
  '@id': `${base}/#site`,
  url: `${base}/`,
  name: conteudo.empresa.nome,
  inLanguage: 'pt-BR',
  publisher: { '@id': `${base}/#organizacao` }
};

// Serviços do catálogo: nome e descrição saem do que o próprio site publica em /servicos (content.ts);
// `url` aponta para a seção ou para a página própria do serviço.
export const catalogoDeServicos: { nome: string; tipo: string; descricao: string; url: string }[] = [
  {
    nome: 'Ensaios de asfalto (misturas asfálticas)',
    tipo: 'Ensaio de laboratório',
    descricao:
      'Projetos de CAUQ e MRAF, dosagem Marshall e Superpave, simulador de tráfego Hamburgo, módulo de resiliência, Flow Number e vida de fadiga.',
    url: '/servicos/ensaios-de-asfalto'
  },
  {
    nome: 'Ensaios de ligantes asfálticos e emulsões',
    tipo: 'Ensaio de laboratório',
    descricao: 'Investigação de emulsões e ligantes asfálticos; extração e recuperação de ligante pelo evaporador rotativo (Abson).',
    url: '/servicos/ensaios-de-ligantes-asfalticos'
  },
  {
    nome: 'Ensaios de solos e agregados',
    tipo: 'Ensaio de laboratório',
    descricao: 'Caracterização de solos e agregados e dosagem de camadas granulares de base e sub-base.',
    url: '/servicos/ensaios-de-solos-e-agregados'
  },
  {
    nome: 'Ensaios de concreto',
    tipo: 'Ensaio de laboratório',
    descricao: 'Ensaios de resistência e dosagens de concreto.',
    url: '/servicos/ensaios-de-concreto'
  },
  {
    nome: 'Sondagens geotécnicas',
    tipo: 'Sondagem',
    descricao: 'Sondagem a trado e a percussão, poços de inspeção, prospecção de jazidas e ensaio de densidade in situ.',
    url: '/servicos/sondagens'
  },
  {
    nome: 'Supervisão e controle tecnológico de obras',
    tipo: 'Controle tecnológico',
    descricao:
      'Planejamento e controle da execução, controle tecnológico e geométrico, ensaios geotécnicos e de materiais, assistência técnica, auditoria de obras e alertas de não conformidade.',
    url: '/servicos/controle-tecnologico'
  },
  {
    nome: 'Laboratórios fixos e móveis',
    tipo: 'Laboratório de obra',
    descricao:
      'Laboratórios em usinas de asfalto e canteiros de obras e unidades móveis que acompanham as frentes de trabalho, com análises imediatas no local de aplicação.',
    url: '/servicos/laboratorio-movel'
  },
  {
    nome: 'Levantamentos de pavimento',
    tipo: 'Levantamento',
    descricao:
      'Fotogrametria georreferenciada, irregularidade longitudinal e ATR por perfilômetro a laser, FWD, pêndulo britânico e mancha de areia.',
    url: '/servicos/levantamentos-de-pavimento'
  },
  {
    nome: 'Cadastro rodoviário georreferenciado',
    tipo: 'Cadastro',
    descricao:
      'Cadastro georreferenciado de elementos viários, bancos de dados, sistemas de informação geográfica (SIG) e retrorrefletância da sinalização.',
    url: '/servicos/cadastro-rodoviario'
  },
  {
    nome: 'Projetos rodoviários em BIM',
    tipo: 'Projeto de engenharia',
    descricao:
      'Estudos de viabilidade (EVTEA), estudos preliminares e projetos executivos rodoviários, urbanos e aeroportuários, do LOD 100 ao LOD 400.',
    url: '/servicos/projetos-rodoviarios-bim'
  },
  {
    nome: 'Consultoria técnica em engenharia viária',
    tipo: 'Consultoria',
    descricao:
      'Controle de qualidade de projetos (CQP), assistência técnica de obras (ATO), laudos, pareceres, auditorias técnicas e revisão de projetos.',
    url: '/servicos#consultoria'
  }
];

const conhecimentos = [
  'ensaio de asfalto', 'ensaios de misturas asfálticas', 'CAUQ', 'CBUQ', 'MRAF', 'dosagem Marshall', 'dosagem Superpave',
  'simulador de tráfego Hamburgo', 'módulo de resiliência', 'Flow Number', 'vida de fadiga', 'ensaio de ligante asfáltico',
  'emulsão asfáltica', 'extração e recuperação de ligante Abson', 'ensaio de solos', 'caracterização de solos',
  'ensaio de agregados', 'granulometria', 'base e sub-base granular', 'ensaio de concreto', 'sondagem a trado',
  'sondagem a percussão', 'poço de inspeção', 'ensaio de densidade in situ', 'controle tecnológico de obras',
  'supervisão de obras rodoviárias', 'laboratório móvel', 'irregularidade longitudinal', 'perfilômetro a laser',
  'deflexão com FWD', 'pêndulo britânico', 'mancha de areia', 'fotogrametria', 'cadastro rodoviário', 'SIG',
  'retrorrefletância', 'projeto rodoviário em BIM', 'EVTEA', 'restauração de pavimentos', 'engenharia viária'
];

// Só a home, /servicos e /contato levam o bloco completo (escritórios, catálogo e assuntos): nas demais o
// Organization enxuto acima basta.
const ROTAS_COM_BLOCO_COMPLETO = new Set(['/', '/servicos', '/contato']);

function organizacaoCompleta() {
  return {
    ...organizacao,
    alternateName: ['Afirma Evias Engenharia Viária', 'Afirma Engenharia', 'E-vias'],
    description:
      'Engenharia viária: ensaios de laboratório em asfalto, solos, agregados, ligantes e concreto, controle tecnológico e supervisão de obras rodoviárias e urbanas, sondagens, levantamentos de pavimento e projetos em BIM.',
    foundingDate: '2002',
    areaServed: { '@type': 'Country', name: 'Brasil' },
    contactPoint: [
      ...organizacao.contactPoint.slice(0, 1).map((p) => ({ ...p, contactType: 'sales', areaServed: 'BR' })),
      {
        '@type': 'ContactPoint',
        contactType: 'customer service',
        telephone: telefoneCelular,
        url: `https://wa.me/${conteudo.empresa.whatsapp}`,
        availableLanguage: 'pt-BR',
        areaServed: 'BR'
      },
      organizacao.contactPoint[1]
    ],
    hasCredential: {
      '@type': 'EducationalOccupationalCredential',
      name: 'ISO 9001 - Sistema de Gestão da Qualidade',
      credentialCategory: 'certificação'
    },
    department: conteudo.empresa.enderecos.map((e) => ({ '@id': `${base}/#${idDoEscritorio(e.cidade)}` })),
    knowsAbout: conhecimentos,
    hasOfferCatalog: {
      '@type': 'OfferCatalog',
      name: 'Serviços da Afirma Evias',
      itemListElement: catalogoDeServicos.map((s) => ({
        '@type': 'Offer',
        itemOffered: {
          '@type': 'Service',
          name: s.nome,
          serviceType: s.tipo,
          description: s.descricao,
          url: `${base}${s.url}`,
          provider: { '@id': `${base}/#organizacao` }
        }
      }))
    }
  };
}

function idDoEscritorio(cidade: string) {
  return cidade.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
}

// um ProfessionalService por escritório (Curitiba/PR e Marília/SP), com o endereço que a página de contato publica
function escritorios() {
  return conteudo.empresa.enderecos.map((e) => ({
    '@type': 'ProfessionalService',
    '@id': `${base}/#${idDoEscritorio(e.cidade)}`,
    name: `${conteudo.empresa.nome} - ${e.cidade}/${e.uf}`,
    parentOrganization: { '@id': `${base}/#organizacao` },
    url: `${base}/contato`,
    image: `${base}/img/og.jpg`,
    telephone: telefoneFixo,
    email: conteudo.empresa.email,
    address: {
      '@type': 'PostalAddress',
      streetAddress: `${e.linha1} - ${e.linha2.split(' — ')[0]}`,
      addressLocality: e.cidade,
      addressRegion: e.uf,
      postalCode: cep(e.linha2),
      addressCountry: 'BR'
    },
    areaServed: { '@type': 'Country', name: 'Brasil' }
  }));
}

// </script> dentro do JSON fecharia a tag antes da hora
// No código vão duas barras antes do u003c: com uma só, o JavaScript já lia o próprio "<" e nada era escapado.
// Passou a importar em 01/12/2026, quando o título da página da vaga começou a vir do RH (Trabalhe conosco).
const escapar = (json: string) => json.replace(/</g, '\\u003c');

// Nome curto de cada rota para a trilha. O menu cobre as principais; as
// juridicas nao estao la e entram aqui, senao o Google monta a trilha sozinho
// a partir da URL e sai "portal-do-titular" no resultado de busca.
const NOMES: Record<string, string> = {
  ...Object.fromEntries(conteudo.navegacao.map((i) => [i.href, i.rotulo])),
  '/trabalhe-com-a-gente': 'Trabalhe com a gente',
  '/politica-de-privacidade': 'Política de privacidade',
  '/termos-de-uso': 'Termos de uso',
  '/portal-do-titular': 'Portal do titular',
  '/acessibilidade': 'Acessibilidade'
};

const ROTA_DE_VAGA = /^\/trabalhe-conosco\/vagas\/\d+$/;
const SUFIXO_TITULO_VAGA = ' | Trabalhe conosco | Afirma Evias';

function itemDaTrilha(position: number, name: string, url: string) {
  return { '@type': 'ListItem', position, name, item: url };
}

// Trilha real da página, ou null quando não há (a home é a raiz; 404, erro, protocolo e páginas de retorno não têm
// trilha). O Google exige BreadcrumbList com itemListElement de pelo menos 2 itens (Início + a página): uma trilha
// só com o "Início", ou uma referência `breadcrumb` a um nó que não existe no grafo (era o caso da home),
// vira o erro crítico "O campo itemListElement não foi encontrado" no Search Console (08/12/2026).
function trilha(rotaAtual: string, titulo: string) {
  const inicio = itemDaTrilha(1, 'Início', `${base}/`);
  const servico = paginaDeServicoPorRota(rotaAtual);
  let itens: Record<string, unknown>[] | null = null;
  if (servico) {
    itens = [
      inicio,
      itemDaTrilha(2, 'Serviços', `${base}/servicos`),
      itemDaTrilha(3, servico.nome, `${base}${rotaAtual}`)
    ];
  } else if (ROTA_DE_VAGA.test(rotaAtual)) {
    // o título da vaga vem do RH: "<vaga> | Trabalhe conosco | Afirma Evias"
    const nomeDaVaga = titulo.endsWith(SUFIXO_TITULO_VAGA) ? titulo.slice(0, -SUFIXO_TITULO_VAGA.length).trim() : '';
    if (nomeDaVaga) {
      itens = [
        inicio,
        itemDaTrilha(2, 'Trabalhe conosco', `${base}/trabalhe-conosco`),
        itemDaTrilha(3, nomeDaVaga, `${base}${rotaAtual}`)
      ];
    }
  } else if (NOMES[rotaAtual]) {
    itens = [inicio, itemDaTrilha(2, NOMES[rotaAtual], `${base}${rotaAtual}`)];
  }
  if (!itens || itens.length < 2) return null;
  return { '@type': 'BreadcrumbList', '@id': `${base}${rotaAtual}#trilha`, itemListElement: itens };
}

export function dadosEstruturados(rotaAtual: string, titulo: string, descricao: string) {
  const completo = ROTAS_COM_BLOCO_COMPLETO.has(rotaAtual);
  const grafo: Record<string, unknown>[] = completo
    ? [organizacaoCompleta(), ...escritorios(), site]
    : [organizacao, site];

  // a trilha só entra no grafo (e só é referenciada pela WebPage) quando existe de verdade
  const trilhaDaPagina = trilha(rotaAtual, titulo);

  grafo.push({
    '@type': 'WebPage',
    '@id': `${base}${rotaAtual}#pagina`,
    url: `${base}${rotaAtual}`,
    name: titulo,
    description: descricao,
    inLanguage: 'pt-BR',
    isPartOf: { '@id': `${base}/#site` },
    about: { '@id': `${base}/#organizacao` },
    primaryImageOfPage: `${base}/img/og.jpg`,
    ...(trilhaDaPagina ? { breadcrumb: { '@id': trilhaDaPagina['@id'] } } : {})
  });

  // página de serviço: o serviço, oferecido pela Organization (a mesma do @graph, por @id)
  const servico = paginaDeServicoPorRota(rotaAtual);
  if (servico) {
    grafo.push({
      '@type': 'Service',
      '@id': `${base}${rotaAtual}#servico`,
      name: servico.h1,
      serviceType: servico.tipo,
      description: servico.descricao,
      url: `${base}${rotaAtual}`,
      inLanguage: 'pt-BR',
      provider: { '@id': `${base}/#organizacao` },
      areaServed: { '@type': 'Country', name: 'Brasil' },
      mainEntityOfPage: { '@id': `${base}${rotaAtual}#pagina` }
    });
  }

  if (trilhaDaPagina) grafo.push(trilhaDaPagina);

  return escapar(JSON.stringify({ '@context': 'https://schema.org', '@graph': grafo }));
}
