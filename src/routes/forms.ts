import type { FastifyInstance } from 'fastify';
import { consultar, consultarUm } from '../db.js';
import { config } from '../config.js';
import * as conteudo from '../content.js';
import { emailValido, gerarProtocolo, hashIp, limpar } from '../utils.js';
import { registrarAuditoria } from '../audit.js';
import { chaveDoContato, comercialLigado, processarFilaComercial } from '../comercial-fila.js';
import { ESCOPO_FICHA_CONTATO, avaliarContato, conferirFicha, cotaContato } from '../antispam.js';
import { ipDe } from '../ip-cliente.js';
import { cnpjNoFormato, normalizarCnpj } from '../cnpj.js';


const limite = { config: { rateLimit: { max: 6, timeWindow: '10 minutes' } } };

export async function rotasFormularios(app: FastifyInstance) {
  // ------------------------------------------------------------- contato
  app.post('/contato', limite, async (request, reply) => {
    const corpo = request.body as Record<string, string>;
    const valores = {
      nome: limpar(corpo.nome, 120),
      sobrenome: limpar(corpo.sobrenome, 120),
      email: limpar(corpo.email, 200),
      telefone: limpar(corpo.telefone, 40),
      empresa: limpar(corpo.empresa, 160),
      cnpj: limpar(corpo.cnpj, 24),
      assunto: limpar(corpo.assunto, 160),
      mensagem: limpar(corpo.mensagem, 5000)
    };
    const consentimento = corpo.consentimento === 'on' || corpo.consentimento === 'true';
    const origem = limpar(corpo.origem, 40) || 'contato';

    // A mesma página de sucesso do envio de verdade, para o robô não perceber o descarte e não mudar de tática.
    const paginaDeSucesso = () =>
      reply.view('pages/contato', {
        titulo: 'Mensagem enviada | Afirma Evias',
        descricao: 'Fale com a Afirma Evias.',
        rotaAtual: '/contato',
        enviado: true,
        erros: [],
        valores: {}
      });

    // Descarte em silêncio: nada é gravado nem avisado a ninguém. O log leva só o evento e o motivo (a data é a do próprio
    // log), sem nome, e-mail, texto nem IP.
    // campo escondido (honeypot): gente não o vê nem o preenche; veio preenchido, é robô
    if (limpar(corpo.website, 100)) {
      request.log.warn({ evento: 'contato_descartado', motivo: 'campo_escondido' });
      return paginaDeSucesso();
    }
    // HTML, alfabeto estrangeiro, link em campo curto, enxurrada de links, nome repetido com link. Os casos duvidosos viram erro
    // visível mais abaixo.
    const veredito = avaliarContato(valores);
    if (veredito.acao === 'descartar') {
      request.log.warn({ evento: 'contato_descartado', motivo: veredito.motivo });
      return paginaDeSucesso();
    }

    // todos os erros de uma vez: a cascata de else-if obrigava um envio por defeito
    const erros: string[] = [];
    if (!valores.nome) erros.push('Escreva seu nome.');
    if (!emailValido(valores.email)) erros.push('Confira o e-mail digitado.');
    if (valores.mensagem.length < 10) erros.push('Conte um pouco mais sobre o que você precisa.');
    // CNPJ é opcional; se preenchido, 14 caracteres (12 letras ou números + 2 dígitos, regra da Receita desde 07/2026). A
    // conferência dos dígitos verificadores é do Comercial.
    if (valores.cnpj && !cnpjNoFormato(valores.cnpj)) erros.push('Confira o CNPJ: são 14 caracteres, letras e números.');
    if (!consentimento) erros.push('Marque o aceite da Política de Privacidade para enviarmos sua mensagem.');
    if (veredito.acao === 'recusar') erros.push(veredito.erro);
    // ficha assinada do formulário: ausente, adulterada, velha ou preenchida mais rápido que uma pessoa
    const ficha = conferirFicha(config.sessionSecret, ESCOPO_FICHA_CONTATO, corpo.ficha);
    if (ficha === 'rapida') erros.push('Foi rápido demais. Confira os dados e envie de novo.');
    else if (ficha !== 'ok') erros.push('Não foi possível confirmar o envio. Recarregue a página e envie de novo (o que você escreveu foi mantido).');
    if (ficha !== 'ok' || veredito.acao === 'recusar') {
      const motivo = veredito.acao === 'recusar' ? veredito.motivo : `ficha_${ficha}`;
      request.log.warn({ evento: 'contato_recusado', motivo });
    }

    const pagina = 'pages/contato';

    // Cota por IP de envios aceitos (5 por hora, 20 por dia). Aviso VISÍVEL, com os canais diretos: quem é gente e passou do
    // limite (escritório inteiro atrás do mesmo IP) não pode achar que o pedido foi enviado.
    if (erros.length === 0 && !cotaContato.permitido(ipDe(request))) {
      request.log.warn({ evento: 'contato_recusado', motivo: 'cota_ip' });
      erros.push('Recebemos muitos envios deste endereço em pouco tempo. Tente de novo mais tarde ou fale direto com a gente pelo WhatsApp ou pelo e-mail desta página.');
      return reply.code(429).view(pagina, {
        titulo: 'Contato | Afirma Evias',
        descricao: 'Fale com a Afirma Evias.',
        rotaAtual: '/contato',
        enviado: false,
        erros,
        valores
      });
    }

    if (erros.length > 0) {
      return reply.code(400).view(pagina, {
        titulo: 'Contato | Afirma Evias',
        descricao: 'Fale com a Afirma Evias.',
        rotaAtual: '/contato',
        enviado: false,
        erros,
        valores
      });
    }

    // Conexão 1 (Institucional → Comercial): com a integração ligada, a linha da fila nasce na MESMA instrução que grava o
    // contato (CTE), então não há contato sem fila nem fila sem contato. Desligada, a segunda parte não insere nada e o
    // site se comporta como antes. O envio em si é assíncrono (comercial-fila.ts): o Comercial fora do ar não atrasa nem
    // derruba a resposta ao visitante.
    const ligado = comercialLigado();
    await consultar(
      `WITH novo AS (
         INSERT INTO contatos (nome, sobrenome, email, telefone, empresa, cnpj, assunto, mensagem, origem, consentimento, ip, user_agent)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id
       )
       INSERT INTO leads_comercial (contato_id, chave, privacidade_versao)
       SELECT id, $13 || id::text, $14 FROM novo WHERE $15::boolean`,
      [
        valores.nome,
        valores.sobrenome,
        valores.email,
        valores.telefone,
        valores.empresa,
        normalizarCnpj(valores.cnpj) || null,
        valores.assunto,
        valores.mensagem,
        origem,
        consentimento,
        ipDe(request),
        String(request.headers['user-agent'] ?? '').slice(0, 400),
        chaveDoContato(''),
        config.versaoPolitica,
        ligado
      ]
    );
    cotaContato.registrar(ipDe(request));
    if (ligado) void processarFilaComercial();


    return reply.view(pagina, {
      titulo: 'Mensagem enviada | Afirma Evias',
      descricao: 'Fale com a Afirma Evias.',
      rotaAtual: '/contato',
      enviado: true,
      erros: [],
      valores: {}
    });
  });

  // -------------------------------------------------------- trabalhe conosco
  // Desde 01/12/2026 a candidatura vai do navegador direto ao AEVIAS RH (src/routes/carreiras.ts); o site não recebe mais
  // currículo. A tabela candidaturas fica só com os envios antigos, até o descarte de 12 meses (src/retencao.ts).

  // ----------------------------------------------------- relato integridade
  app.post('/programa-de-integridade', limite, async (request, reply) => {
    const corpo = request.body as Record<string, string>;
    const anonimo = corpo.anonimo !== 'nao';
    const valores = {
      anonimo,
      titulo: limpar(corpo.titulo, 200),
      categoria: limpar(corpo.categoria, 80),
      relato: limpar(corpo.relato, 8000),
      nome: anonimo ? '' : limpar(corpo.nome, 120),
      email: anonimo ? '' : limpar(corpo.email, 200)
    };

    const erros: string[] = [];
    if (!valores.titulo) erros.push('Dê um título ao relato.');
    if (valores.relato.length < 20) erros.push('Descreva o que aconteceu com mais detalhes.');
    if (!anonimo && !emailValido(valores.email)) erros.push('Confira o e-mail para retorno.');

    if (erros.length > 0) {
      return reply.code(400).view('pages/integridade', {
        titulo: 'Programa de integridade | Afirma Evias',
        descricao: 'Compliance e canal de denúncias.',
        rotaAtual: '/programa-de-integridade',
        integridade: conteudo.integridade,
        enviado: null,
        protocolo: null,
        erros,
        valores
      });
    }

    const protocolo = gerarProtocolo('INT');
    await consultar(
      `INSERT INTO relatos_integridade (protocolo, titulo, relato, categoria, anonimo, nome, email)
       VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [protocolo, valores.titulo, valores.relato, valores.categoria, anonimo, valores.nome || null, valores.email || null]
    );


    return reply.view('pages/integridade', {
      titulo: 'Relato registrado | Afirma Evias',
      descricao: 'Compliance e canal de denúncias.',
      rotaAtual: '/programa-de-integridade',
      integridade: conteudo.integridade,
      enviado: true,
      protocolo,
      erros: [],
      valores: {}
    });
  });

  // ---------------------------------------------------- portal do titular
  app.post('/portal-do-titular', limite, async (request, reply) => {
    const corpo = request.body as Record<string, string>;
    const valores = {
      tipo: limpar(corpo.tipo, 40),
      nome: limpar(corpo.nome, 160),
      email: limpar(corpo.email, 200),
      documento: limpar(corpo.documento, 40),
      detalhes: limpar(corpo.detalhes, 4000)
    };
    const confirma = corpo.confirmacao === 'on';
    const tiposValidos = conteudo.tiposSolicitacaoLgpd.map((t) => t.valor);

    const erros: string[] = [];
    if (!tiposValidos.includes(valores.tipo)) erros.push('Escolha o que você quer solicitar.');
    if (!valores.nome) erros.push('Escreva seu nome completo.');
    if (!emailValido(valores.email)) erros.push('Confira o e-mail digitado.');
    if (!confirma) erros.push('Confirme que os dados são seus para seguirmos com a solicitação.');

    if (erros.length > 0) {
      return reply.code(400).view('pages/lgpd', {
        titulo: 'Portal do titular | Afirma Evias',
        descricao: 'Exerça seus direitos previstos na LGPD.',
        rotaAtual: '/portal-do-titular',
        tipos: conteudo.tiposSolicitacaoLgpd,
        enviado: null,
        protocolo: null,
        erros,
        valores
      });
    }

    const protocolo = gerarProtocolo('LGPD');
    await consultar(
      `INSERT INTO solicitacoes_lgpd (protocolo, tipo, nome, email, documento, detalhes, ip)
       VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [protocolo, valores.tipo, valores.nome, valores.email, valores.documento, valores.detalhes, ipDe(request)]
    );


    return reply.view('pages/lgpd', {
      titulo: 'Solicitação registrada | Afirma Evias',
      descricao: 'Exerça seus direitos previstos na LGPD.',
      rotaAtual: '/portal-do-titular',
      tipos: conteudo.tiposSolicitacaoLgpd,
      enviado: true,
      protocolo,
      erros: [],
      valores: {}
    });
  });

  // ------------------------------------------------- consentimento cookies
  app.post('/api/consentimento', { config: { rateLimit: { max: 30, timeWindow: '10 minutes' } } }, async (request, reply) => {
    const corpo = request.body as Record<string, any>;
    const enviado = limpar(corpo.visitanteId, 64);
    // o id vem do navegador: só letras, números, _ e - (8 a 64); qualquer outra coisa vira um id novo
    const visitanteId = /^[A-Za-z0-9_-]{8,64}$/.test(enviado) ? enviado : hashIp(ipDe(request) + Date.now());
    await consultar(
      `INSERT INTO consentimentos_cookies (visitante_id, necessarios, analiticos, marketing, versao_politica, ip_hash, user_agent)
       VALUES ($1, TRUE, $2, $3, $4, $5, $6)`,
      [
        visitanteId,
        Boolean(corpo.analiticos),
        Boolean(corpo.marketing),
        config.versaoPolitica,
        hashIp(ipDe(request)),
        String(request.headers['user-agent'] ?? '').slice(0, 400)
      ]
    );
    return reply.send({ ok: true, versao: config.versaoPolitica });
  });

  // consulta publica de protocolo
  // Sem limite aqui dava para varrer protocolos: o de integridade revela que
  // existe um relato e em que pe esta, o que fragiliza o canal de denuncia.
  app.get(
    '/protocolo/:codigo',
    { config: { rateLimit: { max: 20, timeWindow: '10 minutes' } } },
    async (request, reply) => {
    const codigo = limpar((request.params as any).codigo, 40).toUpperCase();
    let registro: any = null;
    let tipo = '';

    if (codigo.startsWith('LGPD-')) {
      registro = await consultarUm(
        'SELECT protocolo, tipo, status, criado_em, prazo_em, respondida_em FROM solicitacoes_lgpd WHERE protocolo = $1',
        [codigo]
      );
      tipo = 'lgpd';
    } else if (codigo.startsWith('INT-')) {
      registro = await consultarUm(
        'SELECT protocolo, status, criado_em FROM relatos_integridade WHERE protocolo = $1',
        [codigo]
      );
      tipo = 'integridade';
    }

    // consulta de protocolo nunca vai para buscador; protocolo que não existe responde 404 (não 200)
    reply.header('X-Robots-Tag', 'noindex');
    if (!registro) reply.code(404);
    return reply.view('pages/protocolo', {
      titulo: `Protocolo ${codigo} | Afirma Evias`,
      descricao: 'Acompanhe o andamento do seu protocolo.',
      rotaAtual: '',
      codigo,
      registro,
      tipo
    });
  });
}
