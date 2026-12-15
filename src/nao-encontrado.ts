import type { FastifyReply, FastifyRequest } from 'fastify';

// Página 404 (a mesma do site em qualquer caminho, inclusive sob /admin).
export function naoEncontrado(_request: FastifyRequest, reply: FastifyReply) {
  // 15/12/2026: sem sessão o 404 do painel desenhava o menu inteiro (nomes das rotas internas) para qualquer visitante.
  // O 404 agora é sempre o genérico do site, que não revela nada do painel; as rotas reais do painel já pedem login.
  return reply.code(404).view('pages/404', {
    titulo: 'Página não encontrada',
    descricao: 'O endereço que você acessou não existe.',
    rotaAtual: '',
    naoIndexar: true
  });
}
