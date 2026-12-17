// Cópia exata de aevias-assinatura server/src/util/cnpj.ts (commit 1fb42c2): a regra do CNPJ é a mesma em todos os sistemas.
// Mudou lá, muda aqui igual. Acréscimo só do Site no fim do arquivo (cnpjNoFormato).
/**
 * CNPJ: normalização, dígitos verificadores e formatação. Vale o CNPJ numérico de sempre e o alfanumérico (12 primeiras
 * posições com letras e números, usado nos registros novos desde julho de 2026): o cálculo é o mesmo, com cada caractere
 * valendo o seu código ASCII menos 48 (os dígitos continuam valendo 0 a 9).
 */

/** Maiúsculas, só letras e números (tira pontos, barra, traço e espaços). */
export function normalizarCnpj(valor: string): string {
  return valor.toUpperCase().replace(/[^0-9A-Z]/g, '');
}

const PESOS_13 = [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2];
const PESOS_14 = [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2];

function digito(base: string, pesos: number[]): number {
  let soma = 0;
  for (let i = 0; i < pesos.length; i++) soma += (base.charCodeAt(i) - 48) * pesos[i]!;
  const r = soma % 11;
  return r < 2 ? 0 : 11 - r;
}

/** Aceita com ou sem pontuação. Recusa sequências repetidas (00.000.000/0000-00, 11.111...), que passam no cálculo. */
export function cnpjValido(valor: string): boolean {
  if (!/^[0-9A-Za-z./\-\s]{14,22}$/.test(valor)) return false;
  const c = normalizarCnpj(valor);
  if (!/^[0-9A-Z]{12}\d{2}$/.test(c) || /^(.)\1{13}$/.test(c)) return false;
  const d1 = digito(c, PESOS_13);
  const d2 = digito(c.slice(0, 12) + d1, PESOS_14);
  return d1 === Number(c[12]) && d2 === Number(c[13]);
}

/** `12.345.678/0001-95` a partir dos 14 caracteres (use depois de `cnpjValido`). */
export function formatarCnpj(valor: string): string {
  const c = normalizarCnpj(valor);
  return `${c.slice(0, 2)}.${c.slice(2, 5)}.${c.slice(5, 8)}/${c.slice(8, 12)}-${c.slice(12, 14)}`;
}

// ---------------------------------------------------------------- acréscimo do Site (não existe na Assinatura)
/**
 * Só o formato (12 letras ou números + 2 dígitos), sem conferir os dígitos verificadores: o formulário do site sempre
 * deixou essa conferência para o Comercial, que marca o lead como `cnpj_invalido` em vez de perder o pedido.
 */
export function cnpjNoFormato(valor: string | null | undefined): boolean {
  return /^[0-9A-Z]{12}\d{2}$/.test(normalizarCnpj(String(valor ?? '')));
}
