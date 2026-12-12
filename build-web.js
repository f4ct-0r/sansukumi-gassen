// docs/index.html を作る（全部インラインの1ファイル）。使い方：node build-web.js
import { build } from 'esbuild';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';

const result = await build({
  entryPoints: ['src/app.js'],
  bundle: true,
  format: 'iife',
  target: ['es2022'],
  minify: true,
  legalComments: 'inline',
  write: false,
  charset: 'utf8',
});
let js = result.outputFiles[0].text;
// </script> がスクリプト中に現れても壊れないようにする
js = js.replace(/<\/script/gi, '<\\/script');
const css = readFileSync('src/style.css', 'utf8');
const tpl = readFileSync('src/index.html', 'utf8');
const html = tpl.replace('/*CSS*/', () => css).replace('/*JS*/', () => js);
mkdirSync('docs', { recursive: true });
writeFileSync('docs/index.html', html);
writeFileSync('docs/.nojekyll', '');
console.log(`docs/index.html ${(html.length / 1024).toFixed(1)} KB`);
