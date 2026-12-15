// Porta de entrada só pela Cloudflare (15/12/2026). O site também responde no endereço direto da Railway
// (sae-institucional.up.railway.app), que passa por fora da Cloudflare e de tudo que ela faz (limites, regras, bloqueios).
// Uma Transform Rule da Cloudflare (zona afirmaevias.com.br, "Prova de origem do site") acrescenta o cabeçalho
// X-Origem-Cf com um segredo em toda requisição de afirmaevias.com.br e www; com ORIGEM_CF_SEGREDO definida, o app
// recusa (403) o que chegar sem ele. Sem a variável nada muda (desligado).
//
// ORIGEM_CF_OBSERVAR=1: não recusa, só devolve X-Origem-Cf-Visto: sim|nao (sem revelar o segredo), para conferir a regra da
// Cloudflare antes de ligar de verdade. Isentos: /health e /health/live (healthcheck da Railway, por dentro da rede) e o
// /api/wallpaper/usuarios (já exige Bearer próprio e é lido pelo Painel Infra).
import crypto from 'node:crypto';
import type { FastifyInstance } from 'fastify';

export const CABECALHO_ORIGEM = 'x-origem-cf';
export const ISENTOS_ORIGEM = ['/health', '/health/live', '/api/wallpaper/usuarios'];

const resumo = (v: string) => crypto.createHash('sha256').update(v).digest();

export function origemConfere(segredo: string, recebido: unknown) {
  const valor = Array.isArray(recebido) ? recebido[0] : recebido;
  if (typeof valor !== 'string' || valor === '') return false;
  return crypto.timingSafeEqual(resumo(segredo), resumo(valor));
}

export function exigirOrigemCloudflare(app: FastifyInstance, env: NodeJS.ProcessEnv = process.env) {
  const segredo = (env.ORIGEM_CF_SEGREDO ?? '').trim();
  if (segredo.length < 24) return false; // ausente ou curto demais: desligado
  const observar = env.ORIGEM_CF_OBSERVAR?.trim() === '1';
  app.addHook('onRequest', async (req, reply) => {
    const caminho = req.url.split('?')[0];
    if (ISENTOS_ORIGEM.includes(caminho)) return;
    const ok = origemConfere(segredo, req.headers[CABECALHO_ORIGEM]);
    if (observar) {
      reply.header('X-Origem-Cf-Visto', ok ? 'sim' : 'nao');
      return;
    }
    if (!ok) {
      req.log.warn({ evento: 'origem_recusada', host: req.headers.host });
      return reply
        .code(403)
        .header('Cache-Control', 'no-store')
        .type('text/plain; charset=utf-8')
        .send('Acesso direto não permitido. Use https://afirmaevias.com.br');
    }
  });
  return true;
}
