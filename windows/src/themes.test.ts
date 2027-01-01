// @ts-expect-error Node's types are not installed, and vitest returns '' for a CSS import.
import { readdirSync, readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import swift from '../../macos/quikan/Models/MarkdownTheme.swift?raw';
import { themes } from './themes';

const css = new URL('../../shared/Web/themes/', import.meta.url);

it('lists the same themes as the Mac app, each with its stylesheet', () => {
  const mac = [...swift.matchAll(/id: "([^"]+)",\s*displayName: "([^"]+)",\s*cssFileName: "([^"]+)",\s*isDark: (true|false),\s*backgroundHex: "([^"]+)"/g)]
    .map(([, id, name, file, dark, background]) => ({ id, name, file, dark: dark === 'true', background }));
  expect(themes.map((t) => ({ ...t, file: t.id }))).toEqual(mac);
  const sheets = (readdirSync(css) as string[]).filter((file) => file.endsWith('.css'));
  expect(sheets.sort()).toEqual(themes.map((t) => `${t.id}.css`).sort());
  for (const t of themes) expect(readFileSync(new URL(`${t.id}.css`, css), 'utf8'), t.id).toContain(`--bg-color: ${t.background};`);
});
