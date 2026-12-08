import type { FastifyInstance } from 'fastify';

/**
 * Imagens públicas para os e-mails dos sistemas (AUTH, Comercial), em public/email/: os e-mails as mostram por
 * <img src="https://<site>/email/logo-afirma-evias.png">. Quem carrega é o cliente de e-mail, de outra origem.
 */
export const PREFIXO_EMAIL = '/email/';

/** A imagem pedida em /email/ pode ser embutida por outra origem; o resto do site, não. */
function imagemParaEmail(url: string, tipo: unknown) {
  return url.startsWith(PREFIXO_EMAIL) && typeof tipo === 'string' && tipo.startsWith('image/');
}

/** Páginas do Trabalhe conosco: o formulário de candidatura é enviado pelo navegador direto ao AEVIAS RH. */
const ehCarreiras = (url: string) => url === '/trabalhe-conosco' || url.startsWith('/trabalhe-conosco/') || url.startsWith('/trabalhe-conosco?') || url.startsWith('/trabalhe-conosco#');

/** Cabeçalhos de segurança de todas as respostas do site. `origemRh` (https://host do RH) entra em connect-src e form-action
 * SÓ nas páginas do Trabalhe conosco, onde o formulário envia a candidatura ao RH; o resto do site continua só com 'self'. */
export function cabecalhosDeSeguranca(app: FastifyInstance, producao: boolean, opcoes: { origemRh?: string; hashes?: { css: string; tema: string } } = {}) {
  const estiloEmbutido = opcoes.hashes ? ` ${opcoes.hashes.css}` : '';
  const scriptEmbutido = opcoes.hashes ? ` ${opcoes.hashes.tema}` : '';
  const rh = /^https?:\/\/[a-z0-9.-]+(:\d+)?$/i.test(opcoes.origemRh ?? '') ? opcoes.origemRh! : '';
  app.addHook('onSend', async (req, reply, payload) => {
    // no-transform nas páginas: sem isto a Cloudflare injeta o script de estatísticas dela (barrado pela CSP, vira erro no
    // console) e o decodificador de e-mail (mais um arquivo antes da primeira pintura). A compressão já é feita aqui.
    if (String(reply.getHeader('content-type') ?? '').startsWith('text/html')) {
      const atual = String(reply.getHeader('cache-control') ?? '');
      if (!atual.includes('no-transform')) reply.header('Cache-Control', atual ? `${atual}, no-transform` : 'no-transform');
    }
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('X-Frame-Options', 'SAMEORIGIN');
    reply.header('Referrer-Policy', 'strict-origin-when-cross-origin');
    reply.header('Permissions-Policy', 'geolocation=(), microphone=(), camera=()');
    // isolamento entre origens: impede que outra pagina abra esta em popup e
    // mantenha referencia ao window, e que terceiros embutam nossos recursos.
    // Excecao: as imagens de /email/. O webmail aberto no navegador (outra origem)
    // carrega a imagem direto, e com same-origin o navegador a recusaria. So a
    // imagem muda; paginas, CSS, scripts e a 404 de /email/ seguem same-origin.
    reply.header('Cross-Origin-Opener-Policy', 'same-origin');
    reply.header(
      'Cross-Origin-Resource-Policy',
      imagemParaEmail(req.url, reply.getHeader('content-type')) ? 'cross-origin' : 'same-origin'
    );
    // O site nao usa CDN, fonte externa nem analytics: da para fechar tudo.
    // Nenhum atributo style sobrou nos templates, entao style-src pode ficar em
    // 'self' puro: sem 'unsafe-inline' o navegador recusa qualquer estilo que um
    // XSS tentasse injetar. Uma rota abre excecao para o player de video e recebe
    // politica propria, em vez de afrouxar o cabecalho de todas as paginas.
    const paraRh = rh && ehCarreiras(req.url) ? ` ${rh}` : '';
    const base =
      `default-src 'self'; style-src 'self'${estiloEmbutido}; ` +
      `font-src 'self'; connect-src 'self'${paraRh}; form-action 'self'${paraRh}; ` +
      "frame-ancestors 'self'; base-uri 'self'; object-src 'none'";
    const comVideo = req.url.startsWith('/bruno_magalhaes');
    reply.header(
      'Content-Security-Policy',
      comVideo
        ? `${base}; script-src 'self'${scriptEmbutido} https://www.youtube.com https://s.ytimg.com; ` +
          "img-src 'self' data: https://i.ytimg.com; " +
          'frame-src https://www.youtube.com https://www.youtube-nocookie.com'
        : `${base}; img-src 'self' data:; script-src 'self'${scriptEmbutido}`
    );
    if (producao) reply.header('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    return payload;
  });
}
