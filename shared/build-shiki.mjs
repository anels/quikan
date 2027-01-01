// Builds shared/Web/vendor/shiki.bundle.js from the exact versions in
// package-lock.json: `npm ci --prefix shared && node shared/build-shiki.mjs`.
// Then put the printed SHA-256 (and versions) in THIRD_PARTY_NOTICES.md.
// --check builds without writing and fails if the committed file differs.
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const themes = ['github-light', 'github-dark'];
const langs = ('c cpp csharp css scss docker glsl go graphql haml html java javascript jsx json kotlin lua markdown ' +
  'php python r ruby rust shellscript sql swift toml typescript tsx xml yaml').split(' ');

const imports = (kind, names) => names.map((name, i) => `import ${kind}${i} from 'shiki/${kind}s/${name}.mjs';`).join('\n');
const list = (kind, names) => names.map((_, i) => kind + i).join(',');
const entry = `
import { createHighlighterCore } from 'shiki/core';
import { createJavaScriptRegexEngine } from 'shiki/engine/javascript';
${imports('theme', themes)}
${imports('lang', langs)}
window.__shikiReady = createHighlighterCore({
  themes: [${list('theme', themes)}],
  langs: [${list('lang', langs)}],
  engine: createJavaScriptRegexEngine({ forgiving: true }),
});`;

const { outputFiles, metafile } = await build({
  stdin: { contents: entry, resolveDir: fileURLToPath(new URL('.', import.meta.url)) },
  bundle: true,
  minify: true,
  format: 'iife',
  target: 'safari17',
  write: false,
  metafile: true,
});
const code = outputFiles[0].contents;
const file = new URL('./Web/vendor/shiki.bundle.js', import.meta.url);
const sha = createHash('sha256').update(code).digest('hex');

if (process.argv.includes('--check')) {
  // Git for Windows may check the bundle out with CRLF line endings.
  if (Buffer.from(code).toString() !== readFileSync(file, 'utf8').replace(/\r\n/g, '\n')) {
    console.error('::error::vendor/shiki.bundle.js is not what shared/build-shiki.mjs builds; rebuild it');
    process.exit(1);
  }
} else {
  writeFileSync(file, code);
  // Every package in the bundle needs its license in THIRD_PARTY_NOTICES.md.
  const packages = new Set(Object.keys(metafile.inputs).map((input) => input.match(/.*node_modules\/((?:@[^/]+\/)?[^/]+)/)?.[1]).filter(Boolean));
  console.log('bundled:', [...packages].sort().join(' '));
}
console.log(`shiki.bundle.js SHA-256 ${sha}`);
