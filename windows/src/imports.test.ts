import { expect, it } from 'vitest';

const sources = import.meta.glob<string>(['./*.ts', '!./*.test.ts'], { query: '?raw', import: 'default', eager: true });

// A module in a cycle can run before one it imports, and cannot be tested alone.
it('no module imports itself through others', () => {
  const imports = new Map(Object.entries(sources).map(([file, text]) => [
    file,
    [...text.matchAll(/^(?:import|export)\s(?!type\s)[^;]*?from '(\.\/[\w-]+)';/gm)].map(([, name]) => `${name}.ts`),
  ]));
  expect(imports.get('./main.ts')).toContain('./documents.ts');

  const done = new Set<string>();
  const visit = (file: string, path: string[]): void => {
    if (path.includes(file)) throw new Error([...path.slice(path.indexOf(file)), file].join(' -> '));
    if (done.has(file)) return;
    for (const next of imports.get(file) ?? []) visit(next, [...path, file]);
    done.add(file);
  };
  for (const file of imports.keys()) visit(file, []);
});
