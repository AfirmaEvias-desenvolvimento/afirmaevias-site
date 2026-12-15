import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import formbody from '@fastify/formbody';
import compress from '@fastify/compress';
import { embutidos } from './embutidos.js';
import view from '@fastify/view';
import rateLimit from '@fastify/rate-limit';
import ejs from 'ejs';
import { config, producao } from './config.js';
import * as conteudo from './content.js';
import { pool } from './db.js';
import { ESCOPO_FICHA_CONTATO, emitirFicha } from './antispam.js';
import { ipDe } from './ip-cliente.js';
import { limparSessoesExpiradas } from './auth.js';
import { aplicarRetencao } from './retencao.js';
import { iniciarFilaComercial } from './comercial-fila.js';
import { iniciarFilaAvisos } from './notificacoes.js';
import { iniciarIntegracao } from './integracao-servidor.js';
import { asset } from './assets.js';
import { dadosEstruturados } from './seo.js';
import { formatarData, formatarDataCurta, linhasDeTitulo } from './utils.js';
import { confiancaProxy, hostEscuta, rotasSaude } from './railway.js';
import { rotaWallpaper } from './wallpaper.js';
import { rotasSite } from './routes/site.js';
import { rotasFormularios } from './routes/forms.js';
import { rotasCarreiras, urlsDeVagas } from './routes/carreiras.js';
import { criarClienteCarreiras } from './carreiras.js';
import { rotasAdmin } from './routes/admin.js';
import { naoEncontrado } from './nao-encontrado.js';
import { instalarRedirecionamentosLegados } from './redirecionamentos.js';
import { registrarEstaticos } from './estaticos.js';
import { cabecalhosDeSeguranca } from './cabecalhos.js';
import { exigirOrigemCloudflare } from './origem.js';

const aqui = path.dirname(fileURLToPath(import.meta.url));

// local: true (borda TLS em 127.0.0.1); PUBLIC_HTTP=1 (Railway): TRUST_PROXY_HOPS saltos, padrão 2 (src/railway.ts).
// TRUST_PROXY_HOPS fora de 1 a 3 impede a partida, com a mensagem no log.
let trustProxy: ReturnType<typeof confiancaProxy>;
try {
  trustProxy = confiancaProxy();
} catch (erro) {
  console.error(`[erro] ${(erro as Error).message}`);
  process.exit(1);
}

const app = Fastify({
  logger: producao ? true : { transport: undefined },
  trustProxy,
  // Os formulários do site são texto (o maior é o relato de integridade, 8.000 caracteres): 128 KB sobram. O limite de 5,5 MB
  // era do tempo do envio de currículo, que hoje vai direto ao RH; deixava qualquer um mandar corpo gigante a toda rota.
  bodyLimit: 128 * 1024
});

// Endereços do WordPress antigo (07/12/2026): 301/410 antes da 404. Vem antes de qualquer rota (o hook onRoute as coleta).
instalarRedirecionamentosLegados(app, naoEncontrado);

// Só a Cloudflare entra (ORIGEM_CF_SEGREDO + regra de cabeçalho na zona); sem a variável fica desligado (src/origem.ts).
exigirOrigemCloudflare(app);

await app.register(cookie, { secret: config.sessionSecret });
await app.register(formbody);
// texto ia sem compressao nenhuma: o CSS cai de 43 KB para 8 KB em brotli
await app.register(compress, { encodings: ['br', 'gzip'], threshold: 1024 });
// O plugin responde 429 sozinho, sem passar pelo setErrorHandler, entao a
// pagina de erro do site nao chega a ser renderizada aqui - o corpo e JSON.
// O que da para fazer e devolver uma mensagem util e em portugues: o campo
// pronto do plugin traz o tempo formatado em ingles ("9 minutes"), por isso a
// espera e calculada a partir do ttl, que vem em milissegundos.
await app.register(rateLimit, {
  global: false,
  max: 20,
  timeWindow: '10 minutes',
  // por IP do visitante, não da Cloudflare (src/ip-cliente.ts)
  keyGenerator: (req) => ipDe(req),
  errorResponseBuilder: (_req, contexto) => {
    const minutos = Math.max(1, Math.ceil((contexto.ttl ?? 0) / 60000));
    return {
      statusCode: 429,
      error: 'Too Many Requests',
      message: `Muitas tentativas em pouco tempo. Tente de novo em ${minutos} minuto${minutos > 1 ? 's' : ''}.`
    };
  }
});

// public/ sem sessão (365 dias de cache em produção), inclusive public/email/logo-afirma-evias.png dos e-mails dos sistemas
await registrarEstaticos(app, producao);

const embutido = embutidos();

await app.register(view, {
  engine: { ejs },
  root: path.resolve(aqui, 'views'),
  viewExt: 'ejs',
  defaultContext: {
    siteUrl: config.siteUrl,
    navegacao: conteudo.navegacao,
    empresa: conteudo.empresa,
    cookiesCategorias: conteudo.cookies.categorias,
    heroiPorRota: conteudo.heroiPorRota,
    asset,
    // ficha assinada do formulário de contato, nova a cada página montada (src/antispam.ts)
    fichaContato: () => emitirFicha(config.sessionSecret, ESCOPO_FICHA_CONTATO),
    embutido,
    dadosEstruturados,
    linhas: linhasDeTitulo,
    formatarData,
    formatarDataCurta
  }
});

// nosniff, X-Frame-Options, COOP/CORP, CSP e HSTS (src/cabecalhos.ts); só as imagens de /email/ saem com CORP cross-origin.
// As páginas do Trabalhe conosco liberam o RH em connect-src e form-action (a candidatura vai do navegador direto ao RH).
cabecalhosDeSeguranca(app, producao, { origemRh: config.rhPublicoUrl, hashes: { css: embutido.css.hash, tema: embutido.tema.hash } });

// /health/live (processo de pé, healthcheck da Railway) e /health (confere o banco, como sempre)
rotasSaude(app, () => pool.query('SELECT 1'));

// Painel Infra: GET /api/wallpaper/usuarios, só números, Bearer WALLPAPER_STATS_TOKEN, sem rate limit e sem log de acesso
rotaWallpaper(app, { banco: pool });

// Trabalhe conosco (01/12/2026): vagas e áreas lidas do AEVIAS RH, com cache de 60 s; sem RH_PUBLICO_URL fica indisponível
const clienteCarreiras = criarClienteCarreiras({
  url: config.rhPublicoUrl,
  aoFalhar: (motivo) => app.log.warn({ evento: 'carreiras_rh_indisponivel', motivo })
});
await app.register(rotasSite, { vagasNoAr: () => urlsDeVagas(clienteCarreiras) });
await app.register(rotasCarreiras, { cliente: clienteCarreiras, rhUrl: config.rhPublicoUrl, siteUrl: config.siteUrl });
await app.register(rotasFormularios);
await app.register(rotasAdmin, { prefix: '/admin' });

// a 404 (com os redirecionamentos do WordPress antigo) foi instalada logo depois do Fastify()

app.setErrorHandler((erro: any, request, reply) => {
  request.log.error(erro);
  const status = erro?.statusCode && erro.statusCode < 500 ? erro.statusCode : 500;
  const conhecidos: Record<number, string> = {
    413: 'O arquivo enviado passou do tamanho permitido.',
    400: 'Os dados enviados não foram aceitos. Confira o formulário e tente de novo.'
  };
  // A pagina dizia "quebrou do nosso lado" para tudo, inclusive 400 e 413, que
  // sao dado que o visitante mandou. Culpar o servidor por isso confunde quem
  // esta tentando corrigir o proprio envio.
  const nossoLado = status >= 500;
  return reply.code(status).view('pages/erro', {
    titulo: nossoLado ? 'Algo quebrou aqui' : 'Não deu para seguir',
    descricao: 'Tivemos um problema ao carregar esta página.',
    rotaAtual: '',
    naoIndexar: true,
    cabecalho: nossoLado ? 'Algo quebrou<br>aqui do nosso lado.' : 'Não deu<br>para seguir.',
    ajuda: nossoLado,
    // erro.message de um 4xx desconhecido pode carregar detalhe interno de
    // plugin ou de validacao; nao e informacao para o visitante
    mensagem: conhecidos[status] ?? (nossoLado ? 'Erro interno do servidor.' : 'A requisição não pôde ser atendida.')
  });
});

setInterval(() => {
  limparSessoesExpiradas().catch(() => {});
}, 60 * 60 * 1000).unref();
// sessões de antes do login central (token em claro, sem chaves cifradas) não valem: saem já na subida
limparSessoesExpiradas().catch(() => {});

// descarte pelos prazos da politica: uma vez por dia, e uma vez ao subir
setInterval(() => {
  aplicarRetencao().catch(() => {});
}, 24 * 60 * 60 * 1000).unref();
aplicarRetencao().catch(() => {});

// Conexão 1 (Institucional → Comercial): reenvia os leads pendentes. Não faz nada sem COMERCIAL_API_URL.
iniciarFilaComercial();
iniciarFilaAvisos();

// Feed do produtor 'institucional' para o RH (changes/snapshots/reconciliation por mTLS). Não faz nada sem INTEGRACAO_PORT.
await iniciarIntegracao(pool, { chaveCursorPadrao: config.sessionSecret, versaoPolitica: config.versaoPolitica, areas: conteudo.vagas.areas });

// O Railway manda SIGTERM a cada redeploy. Sem tratar, a requisicao que estava
// no meio do caminho e cortada e o pool do Postgres morre com o processo, sem
// devolver as conexoes. Quem estivesse enviando um formulario nesse instante
// veria erro de rede em vez de resposta.
//
// app.close() para de aceitar conexao nova e espera as que estao em andamento;
// so depois o pool fecha. O prazo existe porque encerramento pendurado e pior
// que encerramento abrupto: o Railway mata o processo de qualquer forma e o
// deploy fica travado esperando.
let encerrando = false;

async function encerrar(sinal: string) {
  if (encerrando) return;
  encerrando = true;
  app.log.info(`${sinal} recebido: encerrando`);

  const prazo = setTimeout(() => {
    app.log.error('encerramento passou de 10s, saindo a forca');
    process.exit(1);
  }, 10_000);
  prazo.unref();

  try {
    await app.close();
    await pool.end();
    clearTimeout(prazo);
    process.exit(0);
  } catch (erro) {
    app.log.error(erro);
    process.exit(1);
  }
}

for (const sinal of ['SIGTERM', 'SIGINT'] as const) {
  process.on(sinal, () => void encerrar(sinal));
}

try {
  const host = hostEscuta();
  await app.listen({ port: config.porta, host });
  console.log(`site no ar em http://${host.includes(':') ? `[${host}]` : host}:${config.porta}`);
} catch (erro) {
  app.log.error(erro);
  process.exit(1);
}
