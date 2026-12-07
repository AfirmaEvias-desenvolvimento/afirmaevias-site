// Regressão de 07/12/2026 (bug achado no RH): o `pg` converte coluna `date` (OID 1082) em `Date` à meia-noite UTC no servidor da
// Railway; o JSON vira "AAAA-MM-DDT00:00:00.000Z" e o navegador em America/Sao_Paulo mostra o DIA ANTERIOR.
//
// O site NÃO sofre disso hoje, porque não tem nenhuma coluna `date` que chegue ao JavaScript:
//  - o schema só usa TIMESTAMPTZ (prazo_em, criado_em, ...) e as telas do painel formatam com `timeZone: 'America/Sao_Paulo'`;
//  - o único `::date` é o `effective_date` do evento do feed, montado DENTRO do jsonb_build_object (o `pg` entrega jsonb como
//    texto JSON, e o valor sai como string "AAAA-MM-DD"); o outro caminho (snapshot) formata com Intl em America/Sao_Paulo.
//    O teste de banco do feed (integracao-feed.test.ts) valida esse evento contra o schema do contrato (`format: date`).
// Este teste trava o futuro: se alguém criar coluna `date`, ele falha até o `db.ts` registrar o parser que devolve o texto
// (como Laboratório, Controle, Planejamento etc. já fazem: `types.setTypeParser(1082, (v) => v)`).
import { test } from 'vitest';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const raiz = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ler = (p: string) => fs.readFileSync(path.join(raiz, p), 'utf8');
const semComentarios = (sql: string) => sql.replace(/--[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '');

// definição de coluna: "nome DATE" no CREATE TABLE ou "ADD COLUMN nome DATE"; "::date" e "date_trunc" não contam
const DEFINICAO = /^\s*[a-z_][a-z0-9_]*\s+date\b(?!\s*\()/i;
const ADICAO = /\badd\s+column\s+(if\s+not\s+exists\s+)?[a-z_][a-z0-9_]*\s+date\b/i;
const colunasDoTipoDate = (sql: string) => sql.split('\n').filter((l) => DEFINICAO.test(l) || ADICAO.test(l));

test('o guarda enxerga coluna date (e ignora ::date, date_trunc e timestamptz)', () => {
  assert.equal(colunasDoTipoDate('CREATE TABLE t (\n  validade DATE NOT NULL,\n  criado_em TIMESTAMPTZ\n);').length, 1);
  assert.equal(colunasDoTipoDate('ALTER TABLE t ADD COLUMN IF NOT EXISTS venc date;').length, 1);
  assert.equal(colunasDoTipoDate("SELECT (x AT TIME ZONE 'UTC')::date, date_trunc('day', y);\n  prazo_em TIMESTAMPTZ NOT NULL").length, 0);
});

test('o schema do site não tem coluna do tipo date (só timestamptz)', () => {
  const sql = semComentarios(ler('db/schema.sql'));
  const colunasDate = colunasDoTipoDate(sql);
  const temParser = /setTypeParser\(\s*1082/.test(ler('src/db.ts'));
  assert.ok(
    colunasDate.length === 0 || temParser,
    `coluna date no schema (${colunasDate.map((l) => l.trim()).join(' | ')}) sem setTypeParser(1082, (v) => v) em src/db.ts: o dia sairia 1 a menos na tela`
  );
});

test('o único ::date do schema fica dentro do jsonb: chega ao JavaScript como texto AAAA-MM-DD, não como Date', () => {
  // o que o pg faz com jsonb: texto JSON → JSON.parse; a data já é string dentro do documento
  const jsonb = pg.types.getTypeParser(3802) as (v: string) => any;
  const evento = jsonb('{"effective_date":"2026-04-13","occurred_at":"2026-04-13T02:00:00.000000Z"}');
  assert.equal(evento.effective_date, '2026-04-13');
  assert.equal(typeof evento.effective_date, 'string');
});

test('prova do mecanismo: o parser padrão do pg para date devolve Date (meia-noite no fuso do servidor)', () => {
  const dateParser = pg.types.getTypeParser(1082) as (v: string) => unknown;
  const v = dateParser('2026-04-13');
  assert.ok(v instanceof Date, 'se isto deixar de ser Date, o guarda acima pode ser removido');
  // e é por isso que, num servidor em UTC, o JSON sairia como 2026-04-13T00:00:00.000Z (dia anterior no navegador de São Paulo)
});

test('as telas do painel formatam instante com America/Sao_Paulo (utils.formatarData/formatarDataCurta)', async () => {
  const { formatarData, formatarDataCurta } = await import('./utils.js');
  // 13/04 às 02:00 UTC é 12/04 23:00 em São Paulo: formatar com o fuso certo, independente do fuso do processo
  assert.equal(formatarDataCurta(new Date('2026-04-13T02:00:00.000Z')), '12/04/2026');
  assert.match(formatarData(new Date('2026-04-13T15:00:00.000Z')), /^13\/04\/2026/);
});
