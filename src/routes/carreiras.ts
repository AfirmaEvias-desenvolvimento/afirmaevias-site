// Trabalhe conosco (pedido do dono de 01/12/2026): páginas de carreiras do site. As vagas e as áreas do banco de talentos
// vêm do AEVIAS RH (src/carreiras.ts, cache de 60 s); o formulário de candidatura é enviado pelo navegador direto ao RH,
// e o site não guarda nada do candidato.
//   GET /trabalhe-conosco              texto curto, vagas abertas com filtro por área e local, banco de talentos
//   GET /trabalhe-conosco/vagas/:vaga  página da vaga com "Candidatar-se" (aceita "12" e "12-titulo")
//   GET /trabalhe-conosco/retorno      volta do formulário enviado sem JavaScript (o RH responde 303 para cá)
//   GET /trabalhe-com-a-gente          endereço antigo: 301 para /trabalhe-conosco (o POST antigo volta para a página nova)
import type { FastifyInstance } from 'fastify';
import * as conteudo from '../content.js';
import { RETORNOS, blocos, dataBR, filtrarVagas, jobPosting, localDaVaga, opcoesFiltro, type ClienteCarreiras } from '../carreiras.js';

export const UFS = ['AC', 'AL', 'AP', 'AM', 'BA', 'CE', 'DF', 'ES', 'GO', 'MA', 'MT', 'MS', 'MG', 'PA', 'PB', 'PR', 'PE', 'PI', 'RJ', 'RN', 'RS', 'RO', 'RR', 'SC', 'SP', 'SE', 'TO'];

export async function rotasCarreiras(app: FastifyInstance, opcoes: { cliente: ClienteCarreiras; rhUrl: string; siteUrl: string }) {
  const { cliente, rhUrl } = opcoes;
  const siteUrl = opcoes.siteUrl.replace(/\/$/, '');
  // tudo que as views do Trabalhe conosco usam em comum
  const base = (dados: Awaited<ReturnType<ClienteCarreiras['buscar']>>) => ({
    carreiras: conteudo.carreiras,
    rhUrl,
    avisoUrl: rhUrl ? `${rhUrl}/privacidade/candidatos` : '',
    // sem o RH configurado ou fora do ar, não há como receber candidatura: o formulário não aparece
    podeCandidatar: dados.disponivel && !!rhUrl,
    curriculoMb: dados.curriculoMb,
    areasBanco: dados.areas,
    ufs: UFS,
    blocos,
    dataBR,
    localDaVaga
  });

  app.get('/trabalhe-com-a-gente', async (_req, reply) => reply.redirect('/trabalhe-conosco', 301));
  // formulário antigo em página guardada no cache do navegador: os dados não são mais recebidos aqui
  app.post('/trabalhe-com-a-gente', async (_req, reply) => reply.redirect('/trabalhe-conosco#banco-de-talentos', 303));

  app.get('/trabalhe-conosco', async (req, reply) => {
    const dados = await cliente.buscar();
    const q = req.query as Record<string, unknown>;
    const filtro = {
      area: typeof q.area === 'string' ? q.area.slice(0, 80) : '',
      local: typeof q.local === 'string' ? q.local.slice(0, 130) : ''
    };
    const vagas = filtrarVagas(dados.vagas, filtro);
    return reply.view('pages/carreiras', {
      titulo: 'Trabalhe Conosco: Vagas em Engenharia Viária | Afirma Evias',
      descricao:
        'Vagas em engenharia viária, supervisão de obras, laboratório e controle tecnológico. Candidate-se ou cadastre seu currículo no banco de talentos.',
      rotaAtual: '/trabalhe-conosco',
      ...base(dados),
      disponivel: dados.disponivel,
      todasVagas: dados.vagas,
      vagas,
      filtro,
      opcoes: opcoesFiltro(dados.vagas)
    });
  });

  app.get('/trabalhe-conosco/vagas/:vaga', async (req, reply) => {
    const m = /^(\d{1,10})(?:-[a-z0-9-]{0,120})?$/.exec(String((req.params as { vaga: string }).vaga));
    const dados = await cliente.buscar();
    const vaga = m ? dados.vagas.find((v) => v.codigo === Number(m[1])) : undefined;
    if (!vaga) {
      return reply.code(404).view('pages/carreira-encerrada', {
        titulo: 'Vaga não encontrada | Afirma Evias',
        descricao: 'Esta vaga não está mais aberta.',
        rotaAtual: '/trabalhe-conosco/vagas',
        naoIndexar: true,
        ...base(dados),
        disponivel: dados.disponivel
      });
    }
    const resumo = vaga.descricao.replace(/\s+/g, ' ').slice(0, 150);
    return reply.view('pages/carreira-vaga', {
      titulo: `${vaga.titulo} | Trabalhe conosco | Afirma Evias`,
      descricao: `${vaga.titulo} em ${localDaVaga(vaga)} (${vaga.tipoVinculoRotulo}). ${resumo}`,
      rotaAtual: `/trabalhe-conosco/vagas/${vaga.codigo}`,
      ...base(dados),
      vaga,
      vagaLd: jobPosting(vaga, {
        siteUrl,
        empresa: { nome: conteudo.empresa.nome, logo: `${siteUrl}/img/logo-horizontal-escuro.png` }
      })
    });
  });

  app.get('/trabalhe-conosco/retorno', async (req, reply) => {
    const q = req.query as Record<string, unknown>;
    const codigo = typeof q.r === 'string' && q.r in RETORNOS ? q.r : 'erro';
    const vaga = typeof q.vaga === 'string' && /^\d{1,10}$/.test(q.vaga) ? Number(q.vaga) : null;
    const retorno = RETORNOS[codigo];
    return reply.code(retorno.ok ? 200 : 400).view('pages/carreiras-retorno', {
      titulo: `${retorno.titulo} | Afirma Evias`,
      descricao: 'Trabalhe conosco na Afirma Evias.',
      rotaAtual: '/trabalhe-conosco/retorno',
      naoIndexar: true,
      retorno,
      codigo,
      vaga
    });
  });
}

/** Vagas no ar para o sitemap (falha do RH = só as páginas fixas). */
export async function urlsDeVagas(cliente: ClienteCarreiras) {
  const dados = await cliente.buscar();
  return dados.vagas.map((v) => `/trabalhe-conosco/vagas/${v.codigo}`);
}
