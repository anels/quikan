// Correctness rules only, no formatting. Run with `npm run lint --prefix shared`.
import globals from 'globals';

// ESLint's recommended rules, without a dependency on @eslint/js.
const rules = {
  'no-cond-assign': 'error',
  'no-const-assign': 'error',
  'no-constant-binary-expression': 'error',
  'no-dupe-args': 'error',
  'no-dupe-else-if': 'error',
  'no-dupe-keys': 'error',
  'no-duplicate-case': 'error',
  'no-fallthrough': 'error',
  'no-func-assign': 'error',
  'no-redeclare': 'error',
  'no-self-assign': 'error',
  'no-undef': 'error',
  'no-unreachable': 'error',
  'no-unsafe-negation': 'error',
  'no-unused-vars': ['error', { args: 'none', caughtErrors: 'none' }],
  'use-isnan': 'error',
  'valid-typeof': 'error',
};

export default [
  { ignores: ['**/node_modules/**', '**/vendor/**'] },
  {
    // The renderer: classic scripts that run in the web view.
    files: ['shared/Web/**/*.js'],
    languageOptions: {
      sourceType: 'script',
      globals: {
        ...globals.browser,
        marked: 'readonly', DOMPurify: 'readonly', katex: 'readonly', mermaid: 'readonly',
      },
    },
    rules,
  },
  {
    files: ['shared/*.js', 'shared/e2e/**/*.js', 'scripts/**/*.js'],
    languageOptions: { sourceType: 'commonjs', globals: { ...globals.node, ...globals.browser } },
    rules,
  },
  {
    files: ['shared/*.mjs'],
    languageOptions: { sourceType: 'module', globals: globals.node },
    rules,
  },
];
