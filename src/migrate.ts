import { pool, consultarUm, consultar } from './db.js';
import { config } from './config.js';
import { vagas } from './content.js';
import { publicarConfiguracao } from './integracao-produtor.js';
import { aplicarRuntime, lerSql, pedeRuntime } from './migracao.js';

async function rodar() {
  await pool.query(lerSql('schema.sql'));
  console.log('schema aplicado');

  // Railway (serviço site-migrate): `node dist/migrate.js --runtime` concede ao papel site_app só DML (db/runtime.sql).
  // Sem a flag (ecossistema local, que roda como o dono e sem papel separado) nada muda.
  if (pedeRuntime()) {
    await aplicarRuntime(pool);
    console.log('privilegios do site_app aplicados');
  }

  // Feed do RH: o trigger precisa da versao do aviso vigente e das areas de vaga publicadas (so elas saem como area_code).
  await publicarConfiguracao(pool, config.versaoPolitica, vagas.areas);

  // Primeiro perfil de admin (ecossistema local): só nome e e-mail. Sem senha: ela é a do SAE, conferida no sistema central, e o
  // acesso ao painel é liberado pelo RH. O perfil é vinculado à conta pelo e-mail exato no primeiro login.
  if (config.admin.email) {
    const email = config.admin.email.trim().toLowerCase();
    const existente = await consultarUm('SELECT id FROM admin_usuarios WHERE lower(email) = $1', [email]);
    if (!existente) {
      await consultar(`INSERT INTO admin_usuarios (nome, email, papel) VALUES ($1,$2,'admin')`, [config.admin.nome, email]);
      console.log(`perfil de admin criado: ${email}`);
    }
  }

  await pool.end();
}

rodar().catch((erro) => {
  console.error(erro);
  process.exit(1);
});
