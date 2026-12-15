// Primeiro administrador do painel: SÓ O PERFIL (nome, e-mail e papel admin), sem senha. A senha de cada pessoa é a do SAE e é
// conferida no sistema central de contas (src/auth.ts); o painel nunca recebe, grava nem compara senha. O acesso ao painel é
// liberado pelo RH (aba de sistemas da pessoa, app Institucional) e, no primeiro login, o perfil é vinculado à conta pelo
// e-mail exato.
//
// Roda dentro do contêiner do `site` (`railway ssh --service site`), com o DATABASE_URL do runtime (site_app), e só depois que
// o dono DESIGNAR a pessoa:
//
//   node dist/admin-inicial.js --email <e-mail> --nome "<nome>" --designacao "<referência da designação do dono>"
//
// O comando recusa se já existir qualquer administrador ativo e grava a criação na trilha de auditoria com a designação.
import { pathToFileURL } from 'node:url';
import { emailValido, limpar } from './utils.js';

export type PedidoAdmin = { email: string; nome: string; designacao: string };
type Banco = { query: (sql: string, parametros?: unknown[]) => Promise<{ rows: any[] }> };

const USO = 'uso: node dist/admin-inicial.js --email <e-mail> --nome "<nome>" --designacao "<referência da designação do dono>"';

/** Lê e confere os argumentos. Lança Error com mensagem legível (sem dado sensível) se algo estiver errado. */
export function lerPedido(argv: readonly string[]): PedidoAdmin {
  const valores: Record<string, string> = {};
  for (let i = 0; i < argv.length; i++) {
    const chave = argv[i];
    if (!['--email', '--nome', '--designacao'].includes(chave)) throw new Error(`opção desconhecida: ${chave}\n${USO}`);
    const valor = argv[i + 1];
    if (valor === undefined || valor.startsWith('--')) throw new Error(`${chave} sem valor\n${USO}`);
    valores[chave.slice(2)] = valor;
    i++;
  }
  const email = limpar(valores.email, 200);
  const nome = limpar(valores.nome, 120);
  const designacao = limpar(valores.designacao, 200);
  if (!emailValido(email)) throw new Error(`--email inválido\n${USO}`);
  if (!nome) throw new Error(`--nome obrigatório\n${USO}`);
  if (designacao.length < 10) throw new Error(`--designacao obrigatória (10 a 200 caracteres: quem designou, quando e por qual meio)\n${USO}`);
  return { email, nome, designacao };
}

/**
 * Cria o perfil do admin numa transação: recusa se já houver admin ativo ou se o e-mail já existir; grava a trilha.
 * Não recebe nem grava senha.
 */
export async function criarAdminInicial(banco: Banco, pedido: PedidoAdmin) {
  await banco.query('BEGIN');
  try {
    // trava a tabela contra duas execuções simultâneas (as duas veriam "nenhum admin" e criariam dois)
    await banco.query('LOCK TABLE admin_usuarios IN SHARE ROW EXCLUSIVE MODE');
    const ativos = await banco.query(`SELECT 1 FROM admin_usuarios WHERE papel = 'admin' AND ativo LIMIT 1`);
    if (ativos.rows.length) throw new Error('Já existe administrador ativo: os demais usuários são criados por ele em /admin/usuarios.');
    const mesmo = await banco.query('SELECT 1 FROM admin_usuarios WHERE lower(email) = lower($1)', [pedido.email]);
    if (mesmo.rows.length) throw new Error('Esse e-mail já tem conta no painel: nada foi criado.');
    const criado = await banco.query(
      `INSERT INTO admin_usuarios (nome, email, papel) VALUES ($1, lower($2), 'admin') RETURNING id`,
      [pedido.nome, pedido.email]
    );
    await banco.query(
      `INSERT INTO auditoria (usuario_id, usuario_email, acao, entidade, entidade_id, detalhes, ip) VALUES (NULL, NULL, 'usuario.criado', 'admin_usuarios', $1, $2, NULL)`,
      [criado.rows[0].id, JSON.stringify({ email: pedido.email.toLowerCase(), papel: 'admin', origem: 'admin-inicial', designacao: pedido.designacao })]
    );
    await banco.query('COMMIT');
    return criado.rows[0].id as string;
  } catch (falha) {
    await banco.query('ROLLBACK').catch(() => {});
    throw falha;
  }
}

async function principal() {
  const pedido = lerPedido(process.argv.slice(2));
  const { pool } = await import('./db.js');
  const cliente = await pool.connect();
  try {
    await criarAdminInicial(cliente, pedido);
    console.log('perfil do administrador inicial criado (a designação ficou na trilha de auditoria); o RH libera o acesso ao painel');
  } finally {
    cliente.release();
    await pool.end();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  principal().catch((falha) => {
    console.error(falha instanceof Error ? falha.message : 'falha ao criar o administrador inicial');
    process.exit(1);
  });
}
