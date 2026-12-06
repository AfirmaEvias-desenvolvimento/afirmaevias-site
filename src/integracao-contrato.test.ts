// Contrato C24 (06/12/2026): publicação sem janela entre C23 e C24. A regra "server" de contracts/vendor/auth-v1/compatibility.json
// vale para quem serve /internal/capabilities (aqui, o feed do RH): devolve o hash declarado em `x-aevias-contract-sha256` se for
// o nosso ou um compatível; sem o cabeçalho, `without_header_contract_sha256`; qualquer outro valor, o nosso.
// Testa a função pura e a rota real (construirIntegracao com par/autorização injetados; sem TLS e sem banco).
import { describe, expect, test } from 'vitest';
import fs from 'node:fs';
import type { Pool } from 'pg';
import { CABECALHO_CONTRATO, CONTRACT_HASH, CONTRATOS_COMPATIVEIS, contratoAnunciado, valido } from './integracao-contrato.js';
import { construirIntegracao } from './integracao-servidor.js';

const compat = JSON.parse(fs.readFileSync(new URL('../contracts/vendor/auth-v1/compatibility.json', import.meta.url), 'utf8'));
const OUTRO = 'f'.repeat(64);

describe('regra de compatibilidade do contrato (C23 ↔ C24)', () => {
  test('o pacote vendorizado traz a regra do AUTH: cabeçalho, lista de compatíveis e o hash para quem não manda cabeçalho', () => {
    expect(CABECALHO_CONTRATO).toBe('x-aevias-contract-sha256');
    expect(CONTRATOS_COMPATIVEIS).toEqual(compat.compatible_contract_sha256);
    expect(CONTRATOS_COMPATIVEIS).not.toContain(CONTRACT_HASH);
  });

  test('declarado = o nosso ou um compatível: devolve o declarado; sem cabeçalho: o do C23; outro valor: o nosso', () => {
    expect(contratoAnunciado(CONTRACT_HASH)).toBe(CONTRACT_HASH);
    for (const h of CONTRATOS_COMPATIVEIS) expect(contratoAnunciado(h)).toBe(h);
    expect(contratoAnunciado(` ${CONTRATOS_COMPATIVEIS[0]?.toUpperCase()} `)).toBe(CONTRATOS_COMPATIVEIS[0]);
    expect(contratoAnunciado(undefined)).toBe(compat.without_header_contract_sha256 ?? CONTRACT_HASH);
    expect(contratoAnunciado(OUTRO)).toBe(CONTRACT_HASH);
    expect(contratoAnunciado('')).toBe(CONTRACT_HASH);
    expect(contratoAnunciado([CONTRACT_HASH, OUTRO])).toBe(CONTRACT_HASH);
  });

  test('/internal/capabilities do feed aplica a regra (coletor do RH no C23 sem cabeçalho, no C24 com cabeçalho)', async () => {
    const app = construirIntegracao({} as Pool, {
      chaveCursor: 'c'.repeat(32),
      par: () => ({ servico: 'rh-collector', sha256: 'a'.repeat(64) }),
      autorizar: async () => {}
    });
    try {
      const pedir = async (cabecalhos: Record<string, string>) => {
        const r = await app.inject({ method: 'GET', url: '/internal/capabilities', headers: cabecalhos });
        expect(r.statusCode).toBe(200);
        expect(valido('Capabilities', r.json())).toBe(true);
        return r.json().contract_sha256 as string;
      };
      expect(await pedir({})).toBe(compat.without_header_contract_sha256 ?? CONTRACT_HASH);
      expect(await pedir({ 'x-aevias-contract-sha256': CONTRACT_HASH })).toBe(CONTRACT_HASH);
      for (const h of CONTRATOS_COMPATIVEIS) expect(await pedir({ 'X-Aevias-Contract-Sha256': h })).toBe(h);
      expect(await pedir({ 'x-aevias-contract-sha256': OUTRO })).toBe(CONTRACT_HASH);
    } finally {
      await app.close();
    }
  });
});
