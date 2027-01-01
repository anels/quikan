// @vitest-environment jsdom
// Start-up.
import { beforeAll, expect, it } from 'vitest';

import html from '../index.html?raw';
import config from '../src-tauri/tauri.conf.json';
import { $, boot } from './testing/app';

let startupTitle: string | null;
beforeAll(async () => {
  await boot();
  startupTitle = $('title').textContent;
});

it('shows only the app icon on welcome and keeps the brand accessible', () => {
  expect(config.identifier).toBe('com.quikan.desktop');
  expect(config.productName).toBe('quikan');
  const page = new DOMParser().parseFromString(html, 'text/html');
  expect(page.title).toBe(config.productName);
  expect(startupTitle).toBe('');
  const welcome = page.querySelector('#welcome')!;
  expect(welcome.textContent).not.toContain(config.productName);
  expect(welcome.querySelector('img')?.alt).toBe(config.productName);
});
