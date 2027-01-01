// Rust and TypeScript declare the same commands, events and shapes. A name that
// differs compiles on both sides and fails only when the app runs.
import { expect, it } from 'vitest';

import documentRs from '../src-tauri/src/document.rs?raw';
import documentCommandsRs from '../src-tauri/src/document_commands.rs?raw';
import fontsRs from '../src-tauri/src/fonts.rs?raw';
import lastReadRs from '../src-tauri/src/last_read.rs?raw';
import newWindowRs from '../src-tauri/src/new_window.rs?raw';
import libRs from '../src-tauri/src/lib.rs?raw';
import pdfRs from '../src-tauri/src/pdf.rs?raw';
import recentFilesRs from '../src-tauri/src/recent_files.rs?raw';
import sessionRs from '../src-tauri/src/session.rs?raw';
import workspaceCommandsRs from '../src-tauri/src/workspace_commands.rs?raw';
import workspaceRs from '../src-tauri/src/workspace.rs?raw';
import { errorText } from './i18n';
import ipc from './ipc.ts?raw';

const rust = [documentRs, documentCommandsRs, fontsRs, lastReadRs, libRs, newWindowRs, recentFilesRs, sessionRs, workspaceCommandsRs, workspaceRs].join('\n');
const camel = (name: string) => name.replace(/_(\w)/g, (_, letter: string) => letter.toUpperCase());
const block = (source: string, start: string) => {
  const at = source.indexOf(start);
  expect(at, start).toBeGreaterThan(-1);
  return source.slice(at + start.length, source.indexOf('\n}', at));
};
const all = (source: string, pattern: RegExp) => [...source.matchAll(pattern)].map((m) => m[1]);

it('names the commands and arguments that Rust registers', () => {
  const registered = all(/generate_handler!\[([^\]]*)\]/.exec(libRs)![1], /(\w+)\s*(?:,|$)/gm);
  // `app` and `state` come from Tauri; the UI sends the rest.
  const inRust = Object.fromEntries([...rust.matchAll(/#\[tauri::command\]\s+(?:pub\(crate\) )?(?:async )?fn (\w+)\(([^)]*)\)/g)]
    .map(([, name, args]) => [name, all(args, /(\w+): /g).filter((arg) => arg !== 'app' && arg !== 'state').map(camel)]));
  const inUi = Object.fromEntries([...block(ipc, 'interface Commands {').matchAll(/^ {2}(\w+)\((?:args: \{([^}]*)\})?\)/gm)]
    .map(([, name, args]) => [name, all(args ?? '', /(\w+)\??: /g)]));
  expect(registered.length).toBeGreaterThan(20);
  expect(Object.keys(inRust).sort()).toEqual([...registered].sort());
  expect(inUi).toEqual(inRust);
});

it('names the events that Rust emits', () => {
  const emitted = new Set(all(rust, /\.emit\(\s*"([\w-]+)"/g));
  expect(emitted.size).toBeGreaterThan(5);
  expect(all(block(ipc, 'interface Events {'), /^ {2}'([\w-]+)':/gm).sort()).toEqual([...emitted].sort());
});

it.each([
  ['Document', 'Doc'], ['Folder'], ['RecentFolder'], ['RecentFile'], ['WorkspaceState'], ['Entry'], ['FileList'], ['Hit'],
  ['SearchBatch'], ['SearchDone'],
])('gives %s the fields that Rust sends', (struct, type = struct) => {
  // The names reach the UI in camelCase only with this attribute, and one on a field could change them again.
  const camelCased = new RegExp(`#\\[serde\\(rename_all = "camelCase"\\)\\]\\s+(?:pub(?:\\(crate\\))? )?struct ${struct} \\{`);
  expect(camelCased.test(rust), `${struct} is sent in camelCase`).toBe(true);
  const fields = block(rust, `struct ${struct} {`);
  expect(fields).not.toContain('serde(');
  const sent = all(fields, /^ {4}(?:pub )?(\w+): /gm).map(camel);
  expect(sent.length).toBeGreaterThan(0);
  expect(all(block(ipc, `export interface ${type} {`), /^ {2}(\w+)\??: /gm).sort()).toEqual(sent.sort());
});

it('knows every answer to a followed link', () => {
  const tagged = /#\[serde\(tag = "kind", rename_all = "lowercase"\)\]\s+pub\(crate\) enum Followed \{/;
  expect(tagged.test(rust), 'Followed is sent with a lowercase kind').toBe(true);
  const inRust = [...block(rust, 'enum Followed {').matchAll(/^ {4}(\w+)(?: \{ (\w+): [^}]*\})?,/gm)]
    .map(([, kind, field]) => `${kind.toLowerCase()} ${field ?? ''}`);
  const inUi = [...ipc.slice(ipc.indexOf('export type Followed =')).split(';\n')[0].matchAll(/\{ kind: ([^};]+)(?:; (\w+): [^}]*)?\}/g)]
    .flatMap(([, kinds, field]) => all(kinds, /'(\w+)'/g).map((kind) => `${kind} ${field ?? ''}`));
  expect(inRust.length).toBeGreaterThan(2);
  expect(inUi.sort()).toEqual(inRust.sort());
});

it('has a message for every error code', () => {
  const codes = [...all(documentRs, /=> "(\w+)"\.into\(\)/g), ...all(workspaceRs + pdfRs + documentCommandsRs + newWindowRs, /const \w+: &str = "([a-z_]+)";/g),
    ...all(rust, /Err\("([a-z_]+)"\.into\(\)\)/g)];
  expect(codes).toContain('conflict');
  expect(codes).toContain('outside_folder');
  expect(codes).toContain('pdf_failed');
    expect(codes).toContain('open_page_failed');
  expect(codes.filter((code) => errorText(code) === code)).toEqual([]);
});
