// Páginas próprias de cada serviço (/servicos/<nome>), para o Google achar "ensaio de asfalto", "ensaio de solos" etc.
//
// REGRA: nada aqui é inventado. Duas fontes só:
//  (a) o texto que o próprio site já publica em /servicos (content.ts, `servicos`): as páginas de campo, controle
//      tecnológico, laboratórios, BIM e cadastro reaproveitam esse texto sem acrescentar fato;
//  (b) a lista de ensaios que o laboratório realmente emite, tirada do sistema do Lab (repositório aevias-laboratorio,
//      src/business-rules/ensaio*.ts: nome do ensaio, FORM do certificado e a norma que o certificado cita). O campo
//      `fonte` de cada ensaio guarda o arquivo do Lab de onde ele veio, só para conferência (não aparece na página).
// Não há menção a acreditação ou certificação nestas páginas.
import { servicos } from './content.js';

export type Ensaio = { nome: string; norma?: string; fonte: string };
export type GrupoDeEnsaios = { titulo: string; ensaios: Ensaio[] };

export type PaginaDeServico = {
  /** último trecho do endereço: /servicos/<slug> */
  slug: string;
  rota: string;
  /** id do bloco correspondente em /servicos (content.ts) */
  servicoId: string;
  /** nome curto, usado na trilha e nos links */
  nome: string;
  h1: string;
  titulo: string;
  descricao: string;
  /** parágrafo de abertura (abaixo do H1) */
  chamada: string;
  /** tipo de serviço no JSON-LD */
  tipo: string;
  /** ensaios do laboratório, por grupo (só nas páginas de ensaio) */
  grupos?: GrupoDeEnsaios[];
  /** itens simples, do próprio texto de /servicos (páginas que não são de ensaio) */
  itens?: string[];
  /** o que não é lista de ensaio: grupos de texto de /servicos (laboratórios, BIM) */
  gruposDeTexto?: { titulo: string; itens: string[] }[];
  /** título e texto do fecho "Onde é feito" */
  onde?: { titulo: string; texto: string };
  /** parágrafo extra sobre a norma ou o método */
  nota?: string;
  /** slugs de outras páginas para o bloco "Veja também" */
  veja: string[];
};

const ONDE_LAB =
  'O laboratório central da Afirma Evias fica em Curitiba/PR, na R. Baltazar Carrasco dos Reis, 2345, Rebouças, e os resultados saem em certificado de ensaio. ' +
  'Para controlar a obra no ritmo dela, montamos laboratórios fixos em usinas de asfalto e canteiros e usamos laboratórios móveis, que acompanham a frente de serviço, com análises imediatas no local. ' +
  'O atendimento é feito pelos escritórios de Curitiba/PR e Marília/SP.';

const pegar = (id: string) => {
  const s = servicos.find((x) => x.id === id);
  if (!s) throw new Error(`serviço ${id} não existe em content.ts`);
  return s as { id: string; titulo: string; resumo: string; itens?: string[]; grupos?: { titulo: string; itens: string[] }[] };
};

const campo = pegar('sondagens');
const supervisao = pegar('supervisao');
const labs = pegar('laboratorios');
const levantamentos = pegar('levantamentos');
const bim = pegar('bim');
const cadastro = pegar('cadastro');

const B = 'business-rules/';

export const paginasDeServico: PaginaDeServico[] = [
  // ------------------------------------------------------------------ ensaios de asfalto
  {
    slug: 'ensaios-de-asfalto',
    rota: '/servicos/ensaios-de-asfalto',
    servicoId: 'ensaios',
    nome: 'Ensaios de asfalto',
    h1: 'Ensaios de asfalto e misturas asfálticas',
    titulo: 'Ensaios de Asfalto e Misturas Asfálticas em Curitiba | Afirma Evias',
    descricao:
      'Ensaios em misturas asfálticas: Marshall, Rice, dano por umidade, módulo de resiliência, Flow Number, Hamburgo, fadiga e IDEAL-CT. Laboratório em Curitiba/PR.',
    chamada:
      'Projetos de CAUQ e MRAF, dosagem Marshall e Superpave e ensaios de desempenho de misturas asfálticas, da caracterização dos materiais ao comportamento da mistura sob carga. Cada resultado sai em certificado de ensaio, com o método e a norma usados.',
    tipo: 'Ensaio de laboratório',
    grupos: [
      {
        titulo: 'Dosagem e parâmetros da mistura',
        ensaios: [
          { nome: 'Parâmetros volumétricos de misturas asfálticas para dosagem', norma: 'DNIT 449/2024-PRO', fonte: B + 'ensaioParametrosVolumetricos.ts (FORM 007 Z / 052 X)' },
          { nome: 'Composição e graduação da mistura de agregados', fonte: B + 'ensaioComposicao.ts (FORM 091 A)' },
          { nome: 'Teor de ligante, granulometria e Marshall da mistura', norma: 'DNIT 428/2022-ME, DNIT 447/2024-ME, DNIT 427/2020-ME', fonte: B + 'ensaioTeorGranMarshall.ts (FORM 109 L / 091 M)' },
          { nome: 'Conferência de projeto (pioneiro) de mistura asfáltica', norma: 'DNIT 447/2024-ME, DNIT 428/2022-ME, DNIT 427/2020-ME', fonte: B + 'ensaioConferenciaProjeto.ts (FORM 109 P / 091 X)' }
        ]
      },
      {
        titulo: 'Corpos de prova e densidades',
        ensaios: [
          { nome: 'Preparação de corpos de prova Marshall', norma: 'DNIT 178/2018-PRO', fonte: B + 'ensaioDph.ts, ensaioDanoUmidade.ts' },
          { nome: 'Densidade aparente de corpos de prova compactados', norma: 'DNIT 428/2022-ME', fonte: B + 'ensaioMecanicoCauq.ts' },
          { nome: 'Densidade relativa máxima medida (Rice)', norma: 'DNIT 427/2020-ME', fonte: B + 'ensaioDensidadeMaxima.ts (FORM 007 G / 052 V)' },
          { nome: 'Densidade máxima teórica e massa específica máxima teórica', norma: 'ABNT NBR 15619:2016', fonte: B + 'ensaioDensidadeMaxima.ts (FORM 052 W)' },
          { nome: 'Grau de compactação', norma: 'DNIT 428/2022-ME, DNER-ME 117/94', fonte: B + 'ensaioGrauCompactacao.ts (FORM 109 K / 091 L)' }
        ]
      },
      {
        titulo: 'Resistência e desempenho',
        ensaios: [
          { nome: 'Estabilidade e fluência Marshall', norma: 'DNIT 447/2024-ME', fonte: B + 'ensaioMecanicoCauq.ts' },
          { nome: 'Resistência à tração por compressão diametral', norma: 'DNIT 136/2018-ME, ABNT NBR 15087:2012', fonte: B + 'ensaioMecanicoCauq.ts' },
          { nome: 'Dano por umidade induzida', norma: 'DNIT 180/2018-ME, ABNT NBR 15617:2015', fonte: B + 'ensaioDanoUmidade.ts (FORM 109 A / 091 B)' },
          { nome: 'Módulo de resiliência de misturas asfálticas', norma: 'DNIT 135/2018-ME', fonte: B + 'ensaioModuloResiliencia.ts (FORM 109 Q / 091 P)' },
          { nome: 'Flow Number: resistência à deformação permanente (ensaio uniaxial de carga repetida)', norma: 'DNIT 184/2018-ME', fonte: B + 'ensaioFlowNumber.ts (FORM 109 T / 091 S)' },
          { nome: 'Deformação permanente em simulador de tráfego tipo Hamburgo', norma: 'AASHTO T 324', fonte: B + 'ensaioDph.ts (FORM 091 C)' },
          { nome: 'Vida de fadiga por compressão diametral à tensão controlada', norma: 'DNIT 183/2018-ME', fonte: B + 'ensaioFadiga.ts (FORM 109 V / 091 U)' },
          { nome: 'IDEAL-CT: índice de tolerância à fissuração', norma: 'ASTM D8225-19', fonte: B + 'ensaioIdealCt.ts (FORM 109 U / 091 T)' }
        ]
      },
      {
        titulo: 'Ligante e granulometria da mistura',
        ensaios: [
          { nome: 'Teor de ligante com extrator Rotarex', norma: 'DNER-ME 053/94', fonte: B + 'ensaioTeorLigante.ts (FORM 007 B 1)' },
          { nome: 'Teor de ligante com extrator Soxhlet', norma: 'DNIT 158/2011-ME, ABNT NBR 16208:2013', fonte: B + 'ensaioTeorLigante.ts (FORM 007 B 2)' },
          { nome: 'Teor de ligante e granulometria da mistura extraída', norma: 'DNIT 412/2025-ME, ABNT NBR 17054:2022', fonte: B + 'ensaioTeorLiganteGran.ts (FORM 007 C / 052 C)' },
          { nome: 'Drenagem de asfalto (Schellenberg)', fonte: B + 'ensaioDrenagemSchellenberg.ts (FORM 109 I / 091 N)' }
        ]
      }
    ],
    onde: { titulo: 'Onde fazemos os ensaios de asfalto', texto: ONDE_LAB },
    nota: 'A extração e a recuperação do ligante pelo evaporador rotativo (Abson) e as caracterizações de ligante e de emulsão estão na página de ensaios de ligantes asfálticos. Os agregados da mistura, na de solos e agregados.',
    veja: ['ensaios-de-ligantes-asfalticos', 'ensaios-de-solos-e-agregados', 'laboratorio-movel', 'controle-tecnologico']
  },

  // ------------------------------------------------------------------ solos e agregados
  {
    slug: 'ensaios-de-solos-e-agregados',
    rota: '/servicos/ensaios-de-solos-e-agregados',
    servicoId: 'ensaios',
    nome: 'Ensaios de solos e agregados',
    h1: 'Ensaios de solos e agregados',
    titulo: 'Ensaios de Solos e Agregados em Curitiba | Afirma Evias',
    descricao:
      'Compactação, ISC (CBR), limites de Atterberg, granulometria, Los Angeles, equivalente de areia, densidade e forma de agregados. Laboratório em Curitiba/PR.',
    chamada:
      'Caracterização de solos e agregados e dosagem de camadas granulares de base e sub-base. Os resultados saem em certificado de ensaio, com a norma usada em cada determinação.',
    tipo: 'Ensaio de laboratório',
    grupos: [
      {
        titulo: 'Solos: compactação e suporte',
        ensaios: [
          { nome: 'Compactação de solos', norma: 'ABNT NBR 7182/2025, DNIT 164/2013-ME', fonte: B + 'ensaioCompactacaoIsc.ts (FORM 109 C / 091 D)' },
          { nome: 'Índice de Suporte Califórnia (ISC, CBR) e expansão', norma: 'ABNT NBR 9895/2025, DNIT 172/2016-ME', fonte: B + 'ensaioCompactacaoIsc.ts (FORM 109 C / 091 D)' },
          { nome: 'Módulo de resiliência de solos', norma: 'DNIT 134/2018-ME', fonte: B + 'ensaioModuloResilienciaSolos.ts (FORM 109 R / 091 Q)' },
          { nome: 'Módulo de resiliência de material estabilizado quimicamente', norma: 'DNIT 181/2018-ME', fonte: B + 'ensaioModuloResilienciaEstabilizado.ts (FORM 109 S / 091 R)' }
        ]
      },
      {
        titulo: 'Solos: caracterização',
        ensaios: [
          { nome: 'Limite de liquidez', norma: 'ABNT NBR 6459/2017', fonte: B + 'ensaioLimitesAtterberg.ts (FORM 109 D / 091 E)' },
          { nome: 'Limite de plasticidade', norma: 'ABNT NBR 7180/2016', fonte: B + 'ensaioLimitesAtterberg.ts (FORM 109 D / 091 E)' },
          { nome: 'Análise granulométrica de solos, com sedimentação', norma: 'ABNT NBR 7181/2025', fonte: B + 'ensaioLimitesAtterberg.ts, ensaioSedimentacao.ts (FORM 109 E / 091 F)' },
          { nome: 'Densidade real dos grãos', norma: 'DNER-ME 093/94', fonte: B + 'ensaioSedimentacao.ts' },
          { nome: 'Massa específica dos sólidos', norma: 'ABNT NBR 6458:2025', fonte: B + 'ensaioMassaEspecificaSolidos.ts (FORM 109 M / 091 O)' },
          { nome: 'Preparação de amostras para ensaios de compactação e caracterização', norma: 'ABNT NBR 6457', fonte: B + 'ensaioLimitesAtterberg.ts, ensaioSedimentacao.ts' },
          { nome: 'Equivalente de areia', norma: 'DNIT 450/2024-ME, ABNT NBR 12052:1992', fonte: B + 'ensaioEqa.ts' }
        ]
      },
      {
        titulo: 'Agregados: granulometria e finos',
        ensaios: [
          { nome: 'Análise granulométrica de agregados graúdos e miúdos', norma: 'DNIT 412/2025-ME, ABNT NBR 17054:2022', fonte: B + 'ensaioGranulometria.ts (FORM 007 A)' },
          { nome: 'Teor de materiais pulverulentos', norma: 'DNIT-ME 266/25', fonte: B + 'ensaioPulverulentos.ts (FORM 007 F / 052 F)' },
          { nome: 'Teor de argila em torrões e materiais friáveis', norma: 'ABNT NBR 7218:2010', fonte: B + 'ensaioTeorArgila.ts (FORM 007 Y / 052 Y)' },
          { nome: 'Absorção de azul de metileno da fração fina', norma: 'ABNT NBR 14949:2017', fonte: B + 'ensaioAzulMetileno.ts (FORM 007 N / 052 K)' },
          { nome: 'Teor de vazios de agregados miúdos não compactados', norma: 'DNIT 415/2019-ME', fonte: B + 'ensaioVaziosNaoCompactados.ts (FORM 109 H / 091 I)' },
          { nome: 'Massa específica real de material finamente pulverizado (filler)', norma: 'DNER-ME 085/94', fonte: B + 'ensaioFiller.ts (FORM 007 K / 052 H)' }
        ]
      },
      {
        titulo: 'Agregados: forma e resistência',
        ensaios: [
          { nome: 'Abrasão Los Angeles', norma: 'DNIT 451/2024-ME, ABNT NBR 16974:2022', fonte: B + 'ensaioAbrasaoLosAngeles.ts (FORM 007 O / 052 L)' },
          { nome: 'Índice de forma com crivos', norma: 'DNIT 424/2020-ME', fonte: B + 'ensaioIndiceForma.ts (FORM 007 U / 052 R)' },
          { nome: 'Índice de forma com paquímetro', norma: 'DNIT 425/2020, ABNT NBR 7809', fonte: B + 'ensaioIndiceFormaPaquimetro.ts (FORM 007 V / 052 S)' },
          { nome: 'Partículas achatadas e alongadas', norma: 'DNIT 429/2020-ME', fonte: B + 'ensaioAchatadasAlongadas.ts (FORM 109 F / 091 G)' },
          { nome: 'Partículas fraturadas', norma: 'DNIT 430/2020-ME', fonte: B + 'ensaioParticulasFraturadas.ts (FORM 109 G / 091 H)' },
          { nome: 'Lamelaridade (método do paquímetro)', norma: 'Manual de Execução DER/PR, Anexo II', fonte: B + 'ensaioLamelaridade.ts (FORM 109 J / 091 K)' },
          { nome: 'Durabilidade com sulfato de sódio ou de magnésio (graúdo e miúdo)', norma: 'DNIT 446/2024-ME', fonte: B + 'ensaioDurabilidadeAgGraudo.ts, ensaioDurabilidadeAgMiudo.ts (FORM 007 X, 007 W)' }
        ]
      },
      {
        titulo: 'Agregados: densidade, absorção e aderência',
        ensaios: [
          { nome: 'Densidade e absorção de agregado graúdo', norma: 'DNIT 413/2021-ME, ABNT NBR 16917:2021', fonte: B + 'ensaioAgregadoGraudo.ts, ensaioDensidadeAgGraudo.ts (FORM 007 R, 007 S)' },
          { nome: 'Densidade e absorção de agregado miúdo', norma: 'DNIT 411/2021-ME, ABNT NBR 16916:2021', fonte: B + 'ensaioAgregadoMiudo.ts, ensaioDensidadeAgMiudo.ts (FORM 007 P, 007 Q)' },
          { nome: 'Adesividade do agregado graúdo ao ligante asfáltico (método estufa)', norma: 'DNIT 452/2024-ME, ABNT NBR 12583:2017', fonte: B + 'ensaioAdesividade.ts (FORM 007 L / 052 I)' },
          { nome: 'Adesividade pelo método expedito', norma: 'ABNT NBR 14329:1999', fonte: B + 'ensaioAdesividadeExpedito.ts (FORM 007 M / 052 J)' }
        ]
      }
    ],
    onde: { titulo: 'Onde fazemos os ensaios de solos e agregados', texto: ONDE_LAB },
    veja: ['sondagens', 'ensaios-de-asfalto', 'laboratorio-movel', 'controle-tecnologico']
  },

  // ------------------------------------------------------------------ ligantes
  {
    slug: 'ensaios-de-ligantes-asfalticos',
    rota: '/servicos/ensaios-de-ligantes-asfalticos',
    servicoId: 'ensaios',
    nome: 'Ensaios de ligantes asfálticos',
    h1: 'Ensaios de ligantes asfálticos e emulsões',
    titulo: 'Ensaios de Ligantes Asfálticos e Emulsões em Curitiba | Afirma Evias',
    descricao:
      'Caracterização de ligante asfáltico (CAP) e de emulsão: penetração, ponto de amolecimento, viscosidade Brookfield, ductilidade e recuperação elástica. Curitiba/PR.',
    chamada:
      'Investigação de emulsões e ligantes asfálticos, com extração e recuperação de ligante pelo evaporador rotativo (Abson). Os limites conferidos no certificado seguem a Resolução ANP nº 897/2022.',
    tipo: 'Ensaio de laboratório',
    grupos: [
      {
        titulo: 'Ligante asfáltico (CAP)',
        ensaios: [
          { nome: 'Penetração a 25 °C, 100 g, 5 s', norma: 'ABNT NBR 6576:2007', fonte: B + 'ensaioCaracterizacaoLigante.ts (FORM 109 O / 091 W)' },
          { nome: 'Ponto de amolecimento', norma: 'ABNT NBR 6560:2016', fonte: B + 'ensaioCaracterizacaoLigante.ts' },
          { nome: 'Viscosidade Brookfield a 135, 150 e 177 °C', norma: 'ABNT NBR 15184:2021', fonte: B + 'ensaioCaracterizacaoLigante.ts' },
          { nome: 'Ponto de fulgor', norma: 'ABNT NBR 11341:2014', fonte: B + 'ensaioCaracterizacaoLigante.ts' },
          { nome: 'Solubilidade em tricloroetileno', norma: 'ABNT NBR 14855:2015', fonte: B + 'ensaioCaracterizacaoLigante.ts' },
          { nome: 'Ductilidade a 25 °C', norma: 'ABNT NBR 6293:2015', fonte: B + 'ensaioCaracterizacaoLigante.ts' },
          { nome: 'Densidade relativa a 20/40 °C', norma: 'ABNT NBR 6296:2012', fonte: B + 'ensaioCaracterizacaoLigante.ts' },
          { nome: 'Variação em massa após o RTFOT', norma: 'ABNT NBR 15235:2009', fonte: B + 'ensaioCaracterizacaoLigante.ts' }
        ]
      },
      {
        titulo: 'Emulsão asfáltica',
        ensaios: [
          { nome: 'Viscosidade Saybolt Furol a 50 °C', norma: 'ABNT NBR 14491/2007', fonte: B + 'ensaioCaracterizacaoEmulsao.ts (FORM 109 N / 091 V)' },
          { nome: 'Peneiração', norma: 'ABNT NBR 14393/2012', fonte: B + 'ensaioCaracterizacaoEmulsao.ts' },
          { nome: 'Carga da partícula', norma: 'ABNT NBR 6567/2015', fonte: B + 'ensaioCaracterizacaoEmulsao.ts' },
          { nome: 'Resíduo da emulsão (método expedito)', norma: 'ABNT NBR 14376/2019', fonte: B + 'ensaioCaracterizacaoEmulsao.ts' },
          { nome: 'Sedimentação', norma: 'DNER-ME 006/94', fonte: B + 'ensaioCaracterizacaoEmulsao.ts' },
          { nome: 'pH', norma: 'ABNT NBR 6299:2012', fonte: B + 'ensaioCaracterizacaoEmulsao.ts' }
        ]
      },
      {
        titulo: 'Resíduo da emulsão',
        ensaios: [
          { nome: 'Penetração, ponto de amolecimento e viscosidade Brookfield a 135 °C do resíduo', norma: 'ABNT NBR 6576:2007, ABNT NBR 6560:2016, ABNT NBR 15184:2021', fonte: B + 'ensaioCaracterizacaoEmulsao.ts' },
          { nome: 'Recuperação elástica a 25 °C, 20 cm', norma: 'ABNT NBR 15086:2022', fonte: B + 'ensaioCaracterizacaoEmulsao.ts' },
          { nome: 'Ductilidade a 25 °C do resíduo', norma: 'ABNT NBR 6293:2015', fonte: B + 'ensaioCaracterizacaoEmulsao.ts' }
        ]
      },
      {
        titulo: 'Ligante na mistura asfáltica',
        ensaios: [
          { nome: 'Extração e recuperação de ligante pelo evaporador rotativo (Abson)', fonte: 'content.ts, servicos "ensaios" (texto de /servicos)' },
          { nome: 'Teor de ligante com extrator Rotarex', norma: 'DNER-ME 053/94', fonte: B + 'ensaioTeorLigante.ts' },
          { nome: 'Teor de ligante com extrator Soxhlet', norma: 'DNIT 158/2011-ME, ABNT NBR 16208:2013', fonte: B + 'ensaioTeorLigante.ts' }
        ]
      }
    ],
    onde: { titulo: 'Onde fazemos os ensaios de ligantes', texto: ONDE_LAB },
    veja: ['ensaios-de-asfalto', 'ensaios-de-solos-e-agregados', 'laboratorio-movel', 'controle-tecnologico']
  },

  // ------------------------------------------------------------------ concreto
  {
    slug: 'ensaios-de-concreto',
    rota: '/servicos/ensaios-de-concreto',
    servicoId: 'ensaios',
    nome: 'Ensaios de concreto',
    h1: 'Ensaios de concreto',
    titulo: 'Ensaios de Concreto: Resistência à Compressão | Afirma Evias',
    descricao:
      'Ensaio de compressão de corpos de prova cilíndricos de concreto (ABNT NBR 5739:2018), resistência e dosagens, com checklist de concretagem no aplicativo.',
    chamada:
      'Ensaios de resistência e dosagens de concreto. A resistência à compressão dos corpos de prova cilíndricos é determinada no laboratório e sai em certificado de ensaio, e o aplicativo da Afirma Evias registra o checklist de concretagem, com o ensaio de slump da carga, direto da obra.',
    tipo: 'Ensaio de laboratório',
    grupos: [
      {
        titulo: 'Concreto',
        ensaios: [
          { nome: 'Ensaio de compressão de corpos de prova cilíndricos de concreto', norma: 'ABNT NBR 5739:2018', fonte: B + 'ensaioConcretoCompressao.ts (FORM 007 T / 052 Q)' }
        ]
      }
    ],
    onde: { titulo: 'Onde fazemos os ensaios de concreto', texto: ONDE_LAB },
    veja: ['controle-tecnologico', 'laboratorio-movel', 'ensaios-de-solos-e-agregados']
  },

  // ------------------------------------------------------------------ páginas a partir do texto de /servicos
  {
    slug: 'sondagens',
    rota: '/servicos/sondagens',
    servicoId: 'sondagens',
    nome: 'Sondagens',
    h1: 'Sondagens e investigações geotécnicas',
    titulo: 'Sondagens Geotécnicas: Trado, Percussão e Poços de Inspeção | Afirma Evias',
    descricao:
      'Sondagem a trado, sondagem a percussão, poços de inspeção, prospecção de jazidas e ensaio de densidade in situ para obras viárias.',
    chamada: campo.resumo,
    tipo: 'Sondagem',
    itens: campo.itens,
    veja: ['ensaios-de-solos-e-agregados', 'levantamentos-de-pavimento', 'controle-tecnologico']
  },
  {
    slug: 'controle-tecnologico',
    rota: '/servicos/controle-tecnologico',
    servicoId: 'supervisao',
    nome: 'Controle tecnológico',
    h1: 'Supervisão e controle tecnológico de obras',
    titulo: 'Controle Tecnológico e Supervisão de Obras Rodoviárias | Afirma Evias',
    descricao:
      'Supervisão e controle tecnológico e geométrico de obras viárias, ensaios geotécnicos e de materiais, auditoria e alertas de não conformidade em tempo real.',
    chamada: supervisao.resumo,
    tipo: 'Controle tecnológico',
    itens: supervisao.itens,
    veja: ['laboratorio-movel', 'ensaios-de-asfalto', 'ensaios-de-solos-e-agregados', 'levantamentos-de-pavimento']
  },
  {
    slug: 'laboratorio-movel',
    rota: '/servicos/laboratorio-movel',
    servicoId: 'laboratorios',
    nome: 'Laboratório móvel',
    h1: 'Laboratório móvel e laboratórios de obra',
    titulo: 'Laboratório Móvel e Laboratórios de Obra e de Usina | Afirma Evias',
    descricao:
      'Laboratórios fixos em usinas de asfalto e canteiros e laboratórios móveis que acompanham a frente de serviço, com análises imediatas no local.',
    chamada: labs.resumo,
    tipo: 'Laboratório de obra',
    gruposDeTexto: labs.grupos,
    veja: ['controle-tecnologico', 'ensaios-de-asfalto', 'ensaios-de-solos-e-agregados']
  },
  {
    slug: 'levantamentos-de-pavimento',
    rota: '/servicos/levantamentos-de-pavimento',
    servicoId: 'levantamentos',
    nome: 'Levantamentos de pavimento',
    h1: 'Levantamentos de condição funcional, estrutural e segurança do pavimento',
    titulo: 'Levantamentos de Pavimento: FWD, Perfilômetro, Pêndulo | Afirma Evias',
    descricao:
      'Levantamento funcional e estrutural de pavimentos: fotogrametria georreferenciada, irregularidade e ATR por perfilômetro a laser, FWD, pêndulo britânico e mancha de areia.',
    chamada: levantamentos.resumo,
    tipo: 'Levantamento',
    itens: levantamentos.itens,
    veja: ['cadastro-rodoviario', 'sondagens', 'projetos-rodoviarios-bim']
  },
  {
    slug: 'projetos-rodoviarios-bim',
    rota: '/servicos/projetos-rodoviarios-bim',
    servicoId: 'bim',
    nome: 'Projetos rodoviários em BIM',
    h1: 'Projetos rodoviários e infraestrutura em BIM',
    titulo: 'Projetos Rodoviários em BIM: Estudos e Projetos Executivos | Afirma Evias',
    descricao:
      'Projetos de rodovias e vias urbanas em BIM, do LOD 100 ao LOD 400: EVTEA, estudos preliminares e projetos executivos com Revit, Civil 3D, Navisworks e InfraWorks.',
    chamada: bim.resumo,
    tipo: 'Projeto de engenharia',
    gruposDeTexto: bim.grupos,
    veja: ['levantamentos-de-pavimento', 'cadastro-rodoviario', 'controle-tecnologico']
  },
  {
    slug: 'cadastro-rodoviario',
    rota: '/servicos/cadastro-rodoviario',
    servicoId: 'cadastro',
    nome: 'Cadastro rodoviário',
    h1: 'Cadastro rodoviário georreferenciado',
    titulo: 'Cadastro Rodoviário Georreferenciado e Retrorrefletância | Afirma Evias',
    descricao:
      'Cadastro georreferenciado de OAE, drenagem, terraplenos e sinalização, bancos de dados, sistemas de informação geográfica (SIG) e retrorrefletância.',
    chamada: cadastro.resumo,
    tipo: 'Cadastro',
    itens: cadastro.itens,
    veja: ['levantamentos-de-pavimento', 'projetos-rodoviarios-bim', 'controle-tecnologico']
  }
];

export const paginaDeServicoPorRota = (rota: string) => paginasDeServico.find((p) => p.rota === rota);

/** Páginas de detalhe de cada bloco de /servicos (id do serviço -> páginas), na ordem em que aparecem. */
export function paginasDoServico(servicoId: string) {
  return paginasDeServico.filter((p) => p.servicoId === servicoId).map((p) => ({ rotulo: p.nome, href: p.rota }));
}
