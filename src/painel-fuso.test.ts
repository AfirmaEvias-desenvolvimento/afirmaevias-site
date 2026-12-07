// Regressão do painel (07/12/2026): o servidor roda em UTC na Railway. Data/hora formatada sem `timeZone` sai no dia
// seguinte para quem registra depois das 21h de Brasília. Todas as telas do painel e da área pública que mostram instante
// têm de passar pelos formatadores de utils.ts (ou ter `timeZone: 'America/Sao_Paulo'` explícito na mesma linha).
import { test } from 'vitest';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ejs from 'ejs';
import * as conteudo from './content.js';

const raiz = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { formatarData, formatarDataCurta } = await import('./utils.js');

// Roda como na Railway: o processo em UTC (o Node aceita trocar TZ em tempo de execução)
process.env.TZ = 'UTC';

// 23:30 de 07/12 em São Paulo é 02:30Z de 08/12: o caso que o bug mostrava com o dia seguinte
const instante = '2026-12-08T02:30:00.000Z';

function arquivos(dir: string, extensoes: RegExp): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return arquivos(p, extensoes);
    return extensoes.test(e.name) ? [p] : [];
  });
}

test('os formatadores mostram 07/12 para 23:30 de São Paulo, com o processo em UTC', () => {
  assert.equal(formatarDataCurta(instante), '07/12/2026');
  assert.equal(formatarDataCurta(new Date(instante)), '07/12/2026');
  assert.match(formatarData(instante), /^07\/12\/2026, 23:30:00$/);
  assert.equal(formatarData(null), '—');
  assert.equal(formatarDataCurta(null), '—');
});

test('nenhum toLocaleDateString/toLocaleString/toLocaleTimeString sem timeZone em src/ (ts e ejs)', () => {
  const alvos = [
    ...arquivos(path.join(raiz, 'src'), /\.(ts|ejs)$/).filter((f) => !f.endsWith('.test.ts')),
  ];
  const chamada = /\.toLocale(Date|Time)?String\(/;
  const culpados: string[] = [];
  for (const f of alvos) {
    fs.readFileSync(f, 'utf8').split('\n').forEach((linha, i) => {
      if (chamada.test(linha) && !/timeZone/.test(linha)) culpados.push(`${path.relative(raiz, f)}:${i + 1}`);
    });
  }
  assert.deepEqual(culpados, [], `chamada sem timeZone: ${culpados.join(', ')}`);
});

test('as telas do painel mostram o dia de São Paulo (renderização real do EJS)', () => {
  const contexto = {
    formatarData,
    formatarDataCurta,
    linhas: (h: string) => h,
    siteUrl: 'https://institucional.afirmaevias.com.br',
    asset: (p: string) => p,
    navegacao: conteudo.navegacao,
    empresa: conteudo.empresa,
    cookiesCategorias: conteudo.cookies.categorias,
    heroiPorRota: conteudo.heroiPorRota,
    dadosEstruturados: () => '',
  };
  const usuario = { nome: 'Teste', email: 't@afirmaevias.com.br', papel: 'admin' };
  const base = { titulo: 'Teste', descricao: '', rotaAtual: '/admin', sucesso: null, erro: null, aviso: null, filtros: {}, ativo: 'x' };
  const renderizar = (view: string, dados: Record<string, unknown>) => {
    const arquivo = path.join(raiz, 'src', 'views', `${view}.ejs`);
    return ejs.render(fs.readFileSync(arquivo, 'utf8'), { ...contexto, ...base, usuario, ...dados }, { filename: arquivo }) as string;
  };

  const auditoria = renderizar('admin/auditoria', {
    registros: [{ criado_em: instante, usuario_email: 'x@y.z', acao: 'teste' }],
    pagina: 1,
    paginas: 1,
  });
  assert.match(auditoria, /07\/12\/2026/);
  assert.doesNotMatch(auditoria, /08\/12\/2026/);

  const eliminacoes = renderizar('admin/eliminacoes-comercial', {
    pendencias: [{ pedido_em: instante, lead_id: 'L1', origem: 'painel', status: 'concluida', concluida_em: instante, concluida_por_nome: 'Ana' }],
  });
  assert.match(eliminacoes, /07\/12\/2026, 23:30:00/);
  assert.doesNotMatch(eliminacoes, /08\/12\/2026/);

  const protocolo = renderizar('pages/protocolo', {
    registro: { status: 'recebido', criado_em: instante, prazo_em: instante },
    tipo: 'lgpd',
    codigo: 'LGPD-1',
  });
  assert.match(protocolo, /Registrado em 07\/12\/2026\./);
  assert.match(protocolo, /Prazo de resposta até 07\/12\/2026\./);
});
