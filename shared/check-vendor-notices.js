#!/usr/bin/env node
// Checks that THIRD_PARTY_NOTICES.md names what shared/Web/vendor/
// actually ships, and that the files are the npm releases pinned in
// shared/package.json (run `npm ci --prefix shared` first). Each library's
// version is read from its own file; Shiki carries none, so its SHA-256 is
// checked and build-shiki.mjs must reproduce it. License texts are not compared:
// check them by hand after a bump. Every vendored file needs a rule below, so a
// new one fails here until it is described.
//
//   node shared/check-vendor-notices.js          check
//   node shared/check-vendor-notices.js --write  first copy the npm files into vendor/
'use strict';

const { execFileSync } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const vendor = path.join(__dirname, 'Web/vendor');
// Git for Windows may check text out with CRLF line endings; compare as LF.
const lf = (text) => text.replace(/\r\n/g, '\n');
const notices = lf(fs.readFileSync(path.join(root, 'THIRD_PARTY_NOTICES.md'), 'utf8'));

const VERSION = String.raw`(\d+\.\d+\.\d+)`;

/**
 * quikan-ext-inline.js needs the string marked is walking to keep its extension
 * scans linear, so the vendored marked also passes it to each start() call.
 * marked turns the tabs in a list item into spaces as soon as any block extension
 * is in use, also in fenced code; without that condition it keeps them.
 */
function patchMarked(source) {
  const swap = (from, to) => {
    if (source.split(from).length !== 2) throw new Error(`marked patch: expected ${from} once; update patchMarked`);
    source = source.replace(from, () => to);
  };
  swap(';for(;e;){if(o&&(o.currentSrc=e),', ',walkBase=e;for(;e;){if(o&&(o.currentSrc=e),');
  swap('.call({lexer:this},g)', '.call({lexer:this,base:walkBase,e:e},g)');
  swap('&&!this.options.extensions?.block?.length', '');
  return source;
}

// `dist` is the npm file under shared/node_modules that `file` must equal.
// gemoji.js is generated from github/gemoji, which is not on npm.
const rules = [
  { file: 'marked.min.js', section: 'marked', pattern: `marked v${VERSION} - a markdown parser`, dist: 'marked/lib/marked.umd.js', patch: patchMarked },
  { file: 'purify.min.js', section: 'DOMPurify', pattern: `@license DOMPurify ${VERSION} `, dist: 'dompurify/dist/purify.min.js' },
  { file: 'katex.min.js', section: 'KaTeX', pattern: `version:"${VERSION}"`, dist: 'katex/dist/katex.min.js' },
  { file: 'mermaid.min.js', section: 'Mermaid', pattern: `=\\{version:"${VERSION}"\\}`, dist: 'mermaid/dist/mermaid.min.js' },
  { file: 'gemoji.js', section: 'gemoji', pattern: `// Source: gemoji v${VERSION} ` },
  { file: 'shiki.bundle.js', section: 'Shiki', sha256: true },
];
// Shipped with KaTeX and carry no version of their own.
const covered = new Set(['katex.min.css', 'fonts']);

const modules = path.join(__dirname, 'node_modules');
// Every vendored file that is a straight copy (or patched copy) of an npm file.
const copies = [
  ...rules.filter((rule) => rule.dist),
  { file: 'katex.min.css', dist: 'katex/dist/katex.min.css' },
  // Listed from the release, so a font it adds or drops is noticed.
  // Only the woff2 files ship: every supported web view reads them.
  ...fs.readdirSync(path.join(modules, 'katex/dist/fonts')).filter((name) => name.endsWith('.woff2'))
    .map((name) => ({ file: `fonts/${name}`, dist: `katex/dist/fonts/${name}`, binary: true })),
];
/** The bytes vendor/<file> should hold. */
function released({ dist, patch, binary }) {
  const bytes = fs.readFileSync(path.join(modules, dist));
  if (binary) return bytes;
  const text = lf(bytes.toString('utf8'));
  return Buffer.from(patch ? patch(text) : text);
}
if (process.argv.includes('--write')) {
  for (const copy of copies) fs.writeFileSync(path.join(vendor, copy.file), released(copy));
}

/** The text of the top-level "## <name>" section, up to the next one. */
function section(name) {
  const lines = notices.split('\n');
  const start = lines.indexOf('## ' + name);
  if (start < 0) return null;
  const end = lines.findIndex((line, i) => i > start && line.startsWith('## '));
  return lines.slice(start, end < 0 ? undefined : end).join('\n');
}

function field(text, label) {
  const match = new RegExp(String.raw`^\*\*${label}:\*\* \x60?([^\s\x60]+)`, 'm').exec(text);
  return match && match[1];
}

const problems = [];
for (const rule of rules) {
  const text = section(rule.section);
  if (!text) {
    problems.push(`THIRD_PARTY_NOTICES.md has no "## ${rule.section}" section for ${rule.file}`);
    continue;
  }
  const file = path.join(vendor, rule.file);
  if (!fs.existsSync(file)) {
    problems.push(`vendor/${rule.file} is missing; update its rule`);
    continue;
  }
  const content = lf(fs.readFileSync(file, 'utf8'));
  if (rule.sha256) {
    const actual = crypto.createHash('sha256').update(content).digest('hex');
    const listed = field(text, 'SHA-256');
    if (listed !== actual) problems.push(`${rule.file} has SHA-256 ${actual}; the notices list ${listed ?? 'none'}`);
    continue;
  }
  const found = [...content.matchAll(new RegExp(rule.pattern, 'g'))].map((m) => m[1]);
  if (found.length !== 1) {
    problems.push(`${rule.file}: expected one version marker, found ${found.length}; update the rule`);
    continue;
  }
  const listed = field(text, 'Version');
  if (listed !== found[0]) problems.push(`${rule.file} is ${found[0]}; the notices list ${listed ?? 'no version'} under ${rule.section}`);
}

for (const copy of copies) {
  const file = path.join(vendor, copy.file);
  if (!fs.existsSync(file)) {
    problems.push(`vendor/${copy.file} is missing; run this script with --write`);
    continue;
  }
  const bytes = fs.readFileSync(file);
  const actual = copy.binary ? bytes : Buffer.from(lf(bytes.toString('utf8')));
  if (!actual.equals(released(copy))) problems.push(`vendor/${copy.file} differs from node_modules/${copy.dist}; run this script with --write`);
}
try {
  execFileSync(process.execPath, [path.join(__dirname, 'build-shiki.mjs'), '--check'], { stdio: ['ignore', 'ignore', 'inherit'] });
} catch {
  problems.push('vendor/shiki.bundle.js does not match shared/build-shiki.mjs');
}
const shiki = JSON.parse(fs.readFileSync(path.join(modules, 'shiki/package.json'), 'utf8')).version;
const listedShiki = field(section('Shiki') ?? '', 'Version');
if (listedShiki !== shiki) problems.push(`Shiki is ${shiki}; the notices list ${listedShiki ?? 'no version'}`);

const releasedFonts = new Set(copies.filter((copy) => copy.binary).map((copy) => path.basename(copy.file)));
for (const name of fs.readdirSync(path.join(vendor, 'fonts'))) {
  if (!name.startsWith('.') && !releasedFonts.has(name)) problems.push(`vendor/fonts/${name} is not in the KaTeX release; delete it`);
}
const described = new Set([...rules.map((rule) => rule.file), ...covered]);
// Dot files (.DS_Store) and Thumbs.db come from the desktop, not from a library.
for (const name of fs.readdirSync(vendor).filter((name) => !name.startsWith('.') && name !== 'Thumbs.db')) {
  if (!described.has(name)) problems.push(`vendor/${name} has no rule in shared/check-vendor-notices.js`);
}

if (problems.length) {
  for (const problem of problems) console.error('::error::' + problem);
  process.exit(1);
}
console.log(`THIRD_PARTY_NOTICES.md matches ${rules.length} vendored libraries.`);
