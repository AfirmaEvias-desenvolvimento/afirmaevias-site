// Login curto (C23, pedido do dono de 03/12/2026, cobrado de novo em 08/12/2026): quem digita só a parte antes do @
// (ex.: gustavo.rocha) entra como <identificador>@afirmaevias.com.br. Com @, o e-mail vale como veio (outro domínio exige
// o e-mail completo). É a mesma regra do AUTH (aevias-auth server/access/login-identifier.mjs). O painel do site tem
// login próprio (admin_usuarios), então a regra precisa morar aqui também.
export const DOMINIO_PADRAO = 'afirmaevias.com.br';

// Letras, números, _, + e -, com pontos só entre eles (sem ponto no início, no fim ou repetido): o padrão do AUTH.
const PARTE_LOCAL = /^[A-Za-z0-9_+-]+(\.[A-Za-z0-9_+-]+)*$/;

/**
 * E-mail usado no login, no freio por conta e na auditoria: aparado e minúsculo, com o domínio completado quando veio só a
 * parte local válida. Qualquer outro valor volta como veio (aparado e minúsculo) e simplesmente não acha conta: a resposta
 * continua a mesma "E-mail ou senha não conferem.", sem dizer se a conta existe.
 */
export function emailDeLogin(valor: string): string {
  const id = valor.trim().toLowerCase();
  if (!id || id.includes('@') || id.length > 64 || !PARTE_LOCAL.test(id)) return id;
  return `${id}@${DOMINIO_PADRAO}`;
}
