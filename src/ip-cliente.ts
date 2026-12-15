// IP do visitante atrás da Cloudflare (15/12/2026). O site fica atrás de DUAS bordas (Cloudflare e Railway). O trustProxy de
// src/railway.ts conta N saltos a partir do socket e, com a Cloudflare na frente, o penúltimo item do X-Forwarded-For é o
// IP da PRÓPRIA Cloudflare (medido em produção: 172.69.x e 172.71.x, faixa da Cloudflare). Resultado antes desta correção:
// o limite por IP de formulário e de login contava por ponto de presença da Cloudflare (muita gente dividindo o mesmo
// contador, e um robô que troca de ponto de presença escapava), e a trilha gravava o IP da Cloudflare.
//
// Regra: o CF-Connecting-IP só vale quando o IP já resolvido pelo trustProxy está nas faixas PUBLICADAS da Cloudflare, isto
// é, quando a conexão chegou mesmo pela Cloudflare. Quem acessa direto o endereço da Railway não consegue fazer o salto
// confiável cair numa faixa da Cloudflare (a borda da Railway descarta o X-Forwarded-For do visitante), então um
// CF-Connecting-IP forjado é ignorado e vale o IP resolvido, como antes.
//
// Faixas de https://www.cloudflare.com/ips-v4 e /ips-v6 (conferidas em 15/12/2026). Mudam raramente; se mudarem, o efeito é
// voltar ao comportamento anterior (IP da borda), nunca confiar num cabeçalho forjado.
import net from 'node:net';
import type { IncomingHttpHeaders } from 'node:http';

const FAIXAS_V4 = [
  '173.245.48.0/20', '103.21.244.0/22', '103.22.200.0/22', '103.31.4.0/22', '141.101.64.0/18', '108.162.192.0/18',
  '190.93.240.0/20', '188.114.96.0/20', '197.234.240.0/22', '198.41.128.0/17', '162.158.0.0/15', '104.16.0.0/13',
  '104.24.0.0/14', '172.64.0.0/13', '131.0.72.0/22'
];
const FAIXAS_V6 = ['2400:cb00::/32', '2606:4700::/32', '2803:f800::/32', '2405:b500::/32', '2405:8100::/32', '2a06:98c0::/29', '2c0f:f248::/32'];

const cloudflare = new net.BlockList();
for (const faixa of FAIXAS_V4) {
  const [base, bits] = faixa.split('/');
  cloudflare.addSubnet(base, Number(bits), 'ipv4');
}
for (const faixa of FAIXAS_V6) {
  const [base, bits] = faixa.split('/');
  cloudflare.addSubnet(base, Number(bits), 'ipv6');
}

/** "::ffff:172.71.1.2" vira "172.71.1.2"; qualquer outra coisa segue como veio. */
function normalizar(ip: string) {
  const m = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(ip.trim());
  return m ? m[1] : ip.trim();
}

export function ehIpDaCloudflare(ip: string | undefined | null) {
  if (!ip) return false;
  const limpo = normalizar(ip);
  const familia = net.isIP(limpo);
  if (!familia) return false;
  return cloudflare.check(limpo, familia === 6 ? 'ipv6' : 'ipv4');
}

/** IP do visitante: o CF-Connecting-IP quando a conexão veio pela Cloudflare; senão, o IP que o trustProxy resolveu. */
export function ipDoCliente(ipResolvido: string, headers: IncomingHttpHeaders): string {
  if (!ehIpDaCloudflare(ipResolvido)) return ipResolvido;
  const bruto = headers['cf-connecting-ip'];
  const valor = normalizar(String(Array.isArray(bruto) ? bruto[0] : (bruto ?? '')));
  // o cabeçalho tem de ser UM endereço válido (nada de lista nem texto) e não pode ser outro IP da Cloudflare
  if (net.isIP(valor) === 0 || ehIpDaCloudflare(valor)) return ipResolvido;
  return valor;
}

/** Atalho para as rotas: `ipDe(request)` no lugar de `request.ip`. */
export const ipDe = (request: { ip: string; headers: IncomingHttpHeaders }) => ipDoCliente(request.ip, request.headers);
