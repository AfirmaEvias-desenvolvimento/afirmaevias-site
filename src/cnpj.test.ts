// CNPJ alfanumérico (Receita, desde 31/07/2026): mesma regra da Assinatura, numérico de sempre continua igual.
import { test } from 'vitest';
import assert from 'node:assert/strict';
import { cnpjValido, formatarCnpj, normalizarCnpj } from './cnpj.js';

test('CNPJ alfanumérico oficial vale, com e sem pontuação, e em minúsculas', () => {
  assert.equal(cnpjValido('12.ABC.345/01DE-35'), true);
  assert.equal(cnpjValido('12ABC34501DE35'), true);
  assert.equal(cnpjValido('12.abc.345/01de-35'), true);
  assert.equal(normalizarCnpj('12.abc.345/01de-35'), '12ABC34501DE35');
  assert.equal(formatarCnpj('12abc34501de35'), '12.ABC.345/01DE-35');
});

test('CNPJ numérico continua igual', () => {
  assert.equal(cnpjValido('11.222.333/0001-81'), true);
  assert.equal(cnpjValido('11222333000181'), true);
  assert.equal(formatarCnpj('11222333000181'), '11.222.333/0001-81');
});

test('recusa dígito errado, sequência repetida, tamanho errado e letra no dígito verificador', () => {
  assert.equal(cnpjValido('11.222.333/0001-82'), false);
  assert.equal(cnpjValido('12.ABC.345/01DE-36'), false);
  assert.equal(cnpjValido('00.000.000/0000-00'), false);
  assert.equal(cnpjValido('11111111111111'), false);
  assert.equal(cnpjValido('AAAAAAAAAAAAAA'), false);
  assert.equal(cnpjValido('123'), false);
  assert.equal(cnpjValido('12.ABC.345/01DE-3X'), false);
});
