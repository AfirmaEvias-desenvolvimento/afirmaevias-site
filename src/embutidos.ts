// CSS e script do tema vão DENTRO da página: eram os dois arquivos que seguravam a primeira pintura (PageSpeed, 08/12/2026).
// A CSP continua sem 'unsafe-inline': cada conteúdo é liberado pelo próprio SHA-256 (ver src/cabecalhos.ts).
// Na imagem da Railway os arquivos de public/ já chegam minificados (scripts/minificar.mjs).
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

function ler(caminho: string) {
  // o navegador troca CRLF por LF antes de conferir o hash: sem isto o checkout do Windows seria recusado
  const texto = fs.readFileSync(path.join(process.cwd(), 'public', caminho), 'utf8').replace(/\r\n?/g, '\n');
  return { texto, hash: `'sha256-${crypto.createHash('sha256').update(texto).digest('base64')}'` };
}

export function embutidos() {
  return { css: ler('css/site.css'), tema: ler('js/tema.js') };
}
