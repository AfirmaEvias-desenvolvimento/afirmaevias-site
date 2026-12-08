// Minifica public/css e public/js no lugar. Roda só na montagem da imagem (deploy/railway/Dockerfile):
// no repositório os arquivos continuam legíveis.
import fs from 'node:fs';
import path from 'node:path';
import { transform } from 'esbuild';

for (const [pasta, loader] of [['public/css', 'css'], ['public/js', 'js']]) {
  for (const nome of fs.readdirSync(pasta).filter((n) => n.endsWith(`.${loader}`))) {
    const arquivo = path.join(pasta, nome);
    const antes = fs.readFileSync(arquivo, 'utf8');
    const { code } = await transform(antes, { loader, minify: true, charset: 'utf8' });
    fs.writeFileSync(arquivo, code);
    console.log(`${arquivo}: ${antes.length} -> ${code.length}`);
  }
}
