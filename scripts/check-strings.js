// Checks that the strings both apps share are the same in the Mac app's files.
// windows/src/shared-strings.json holds them once: "mac" lists the keys they
// have in Localizable.strings, "text" the wording in the order of `locales`.
// Words that follow each platform's own usage stay out of it.
const { readFileSync } = require('node:fs');
const { join } = require('node:path');

const root = join(__dirname, '..');
const locales = ['en', 'zh-Hans', 'ja', 'es', 'de', 'ko', 'zh-Hant'];
const shared = JSON.parse(readFileSync(join(root, 'windows/src/shared-strings.json'), 'utf8'));

function macStrings(locale) {
  const text = readFileSync(join(root, 'macos', 'quikan', `${locale}.lproj`, 'Localizable.strings'), 'utf8');
  const entries = text.matchAll(/^"((?:[^"\\]|\\.)*)"\s*=\s*"((?:[^"\\]|\\.)*)";/gm);
  return new Map([...entries].map(([, key, value]) => [JSON.parse(`"${key}"`), JSON.parse(`"${value}"`)]));
}

const problems = [];
locales.forEach((locale, column) => {
  const mac = macStrings(locale);
  for (const [name, { mac: keys, text }] of Object.entries(shared)) {
    if (text.length !== locales.length) problems.push(`${name}: ${text.length} translations, not ${locales.length}`);
    for (const key of keys) {
      if (mac.get(key) !== text[column]) {
        problems.push(`${locale} "${key}": the Mac has ${JSON.stringify(mac.get(key))}, shared-strings.json has ${JSON.stringify(text[column])}`);
      }
    }
  }
});

for (const problem of problems) console.error(problem);
if (problems.length) process.exit(1);
console.log(`${Object.keys(shared).length} shared strings match in ${locales.length} languages.`);
