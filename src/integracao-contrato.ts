// Contrato AEVIAS-HIPERSISTEMA-1.0 (lado produtor 'institucional'): validação dos DTOs com os schemas oficiais.
// O pacote em contracts/vendor/auth-v1 é cópia de aevias-auth/contracts/v1 (só manifest.json, schemas.json e, desde o C24,
// compatibility.json, que são o que o produtor usa); nunca é editado. O sha256 do manifesto é o `contract_sha256` que o RH
// confere em /internal/capabilities, e schemas.json/compatibility.json são conferidos contra o manifesto na subida: byte
// divergente derruba o listener.
// Este módulo não importa config nem banco, para os testes usarem sem DATABASE_URL.
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import AjvModule from 'ajv/dist/2020.js';
import formatsModule from 'ajv-formats';

const raiz = new URL('../contracts/vendor/auth-v1/', import.meta.url);
const ler = (nome: string) => readFileSync(new URL(nome, raiz));

const manifesto = JSON.parse(ler('manifest.json').toString('utf8'));
export const CONTRACT_VERSION = manifesto.contract_version as string;
export const CONTRACT_HASH = manifesto.sha256 as string;

/** Bytes de um arquivo do pacote, conferidos contra o manifesto (tamanho e sha256). */
function conferido(nome: string) {
  const bytes = ler(nome);
  const esperado = manifesto.files[nome];
  if (!esperado || bytes.length !== esperado.bytes || createHash('sha256').update(bytes).digest('hex') !== esperado.sha256)
    throw new Error(`contracts/vendor/auth-v1/${nome} diverge do manifesto`);
  return bytes;
}

const bytesSchemas = conferido('schemas.json');

// Publicação sem janela C23 ↔ C24 (contracts/vendor/auth-v1/compatibility.json, regra "server"): quem chama
// /internal/capabilities declara o próprio hash em `x-aevias-contract-sha256`; a resposta devolve o hash declarado se for o
// nosso ou um compatível, o `without_header_contract_sha256` (o C23) se o cabeçalho não veio, e o nosso em qualquer outro caso.
const compatibilidade = JSON.parse(conferido('compatibility.json').toString('utf8')) as {
  header: string;
  compatible_contract_sha256: string[];
  without_header_contract_sha256: string | null;
};
export const CABECALHO_CONTRATO = compatibilidade.header.toLowerCase();
export const CONTRATOS_COMPATIVEIS: readonly string[] = Object.freeze([...compatibilidade.compatible_contract_sha256]);

/** `contract_sha256` que /internal/capabilities anuncia para quem declarou `declarado` (undefined = sem o cabeçalho). */
export function contratoAnunciado(declarado: string | string[] | undefined): string {
  if (declarado === undefined) return compatibilidade.without_header_contract_sha256 ?? CONTRACT_HASH;
  const hash = typeof declarado === 'string' ? declarado.trim().toLowerCase() : '';
  return hash === CONTRACT_HASH || CONTRATOS_COMPATIVEIS.includes(hash) ? hash : CONTRACT_HASH;
}

const schemas = JSON.parse(bytesSchemas.toString('utf8'));
const Ajv = AjvModule as unknown as typeof AjvModule.default;
const formatos = formatsModule as unknown as typeof formatsModule.default;
const ajv = new Ajv({ strict: false, allErrors: false });
formatos(ajv);
ajv.addSchema(schemas);

export function valido(nome: string, valor: unknown): boolean {
  return !!ajv.validate({ $ref: `${schemas.$id}#/$defs/${nome}` }, valor);
}

/** Erro de feed com o corpo exato do schema `Error` do contrato (sem dado pessoal, sem detalhe interno). */
export class ErroFeed extends Error {
  constructor(
    public status: number,
    public code: string,
    public categoria: 'permission' | 'schema' | 'network' | 'conflict' | 'unknown' = 'permission',
    public mensagem = 'Operação não permitida.'
  ) {
    super(code);
  }
  corpo(requestId: string) {
    return {
      error: this.mensagem,
      code: this.code,
      errorCategory: this.categoria,
      request_id: requestId,
      retryable: this.status >= 500 || this.status === 429
    };
  }
}

/** Valida uma RESPOSTA nossa: se o produtor montar algo fora do schema, vira 503 em vez de vazar dado fora do contrato. */
export function resposta<T>(nome: string, valor: T): T {
  if (!valido(nome, valor)) throw new ErroFeed(503, 'dependency_contract_mismatch', 'schema', 'Serviço indisponível. Tente novamente.');
  return valor;
}
