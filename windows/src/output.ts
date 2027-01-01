import baseCss from '../../shared/Web/quikan-base.css?raw';
import katexCss from '../../shared/Web/vendor/katex.min.css?raw';
import { currentFontStacks } from './appearance';
import { report, showBanner } from './banner';
import { flushRender, showPreviewStopped } from './documents';
import { t } from './i18n';
import { invoke } from './ipc';
import { preview } from './panes';
import { displayName, documentRevision, getDoc, onDocument } from './session';
import { currentTheme, settings } from './settings';

// The renderer's own styles are inlined into an exported HTML file, so it
// opens without the app. Read at build time: nothing is fetched at runtime.
const themeFiles = import.meta.glob<string>('../../shared/Web/themes/*.css', {
  eager: true,
  query: '?raw',
  import: 'default',
});
const fontFiles = import.meta.glob<string>('../../shared/Web/vendor/fonts/*.woff2', {
  query: '?inline',
  import: 'default',
});

export const print = () => exportAs('print');

interface ExportRequest {
  id: number;
  kind: 'html' | 'pdf' | 'print';
  revision: string;
  title: string;
  theme: string;
  dark: boolean;
  fonts: ReturnType<typeof currentFontStacks>;
  fontSize: number;
  pageWidth: string;
  paper: string;
  rendering: boolean;
}

let exportRequest: ExportRequest | null = null;
let exportTimer = 0;
let lastExport = 0;

function clearRequest(request: ExportRequest) {
  if (exportRequest !== request) return false;
  exportRequest = null;
  window.clearTimeout(exportTimer);
  return true;
}

export function previewInterruptedExport() {
  const request = exportRequest;
  if (request && clearRequest(request)) showBanner(t('exportPreviewRestarted'), [['ok', () => {}]]);
}

function exportChanged(request: ExportRequest) {
  if (clearRequest(request)) showBanner(t('exportChanged'), [['ok', () => {}]]);
}

function isCurrent(request: ExportRequest) {
  return exportRequest === request && documentRevision() === request.revision;
}

onDocument(() => {
  const request = exportRequest;
  if (request) queueMicrotask(() => { if (!isCurrent(request)) exportChanged(request); });
});

/** The renderer's CSS with the fonts it names as data URLs, ready to embed. */
async function standaloneCSS(themeId: string): Promise<string> {
  const themePath = Object.keys(themeFiles).find((path) => path.endsWith(`/themes/${themeId}.css`));
  const css = [katexCss, baseCss, themePath ? themeFiles[themePath] : ''].join('\n');
  const fonts = await Promise.all(
    Object.entries(fontFiles).map(async ([path, load]) => [path, await load()] as const),
  );
  return css.replace(/url\((['"]?)fonts\/([^'")]+)\1\)/g, (whole, _quote, name: string) => {
    const entry = fonts.find(([path]) => path.endsWith(`/${name}`));
    return entry ? `url(${entry[1]})` : whole;
  });
}

const escapeHTML = (text: string) =>
  text.replace(/[&<>"]/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[char] ?? char));

/** Characters of data URLs one export may hold: V8 strings end near 512M. */
export const limits = { embedded: 256 * 2 ** 20 };

/** The name of a local file from its URL's path, which starts with the number of the document. */
function localName(path: string, timesEncoded: number): string {
  let name = path.replace(/^\/(?:\d+(?:-\d+)?\/)?/, '');
  try {
    for (let i = 0; i < timesEncoded; i++) name = decodeURIComponent(name);
  } catch {
    // A literal "%", as in "50%.png".
  }
  return name;
}

/** Swaps the preview's local media URLs for the files' own bytes. Rust checks each path against
 * the open document's folder, as for the preview. `missing` names the files it could not swap. */
async function embedMedia(content: string, request: ExportRequest) {
  // Inert: nothing in a template loads or runs.
  const template = document.createElement('template');
  template.innerHTML = content;
  const found = new Map<string, string | null>();
  const missing = new Set<string>();
  let size = 0;
  // One at a time, so what is past the cap does not depend on which file is read first.
  for (const name of ['src', 'poster']) {
    for (const element of template.content.querySelectorAll(`[${name}]`)) {
      if (!isCurrent(request)) break;
      const source = element.getAttribute(name)!;
      const path = /^(?:quikan-local:\/\/localhost|https?:\/\/quikan-local\.localhost)(\/[^?#]*)/
        .exec(source)?.[1];
      if (!path) continue;
      if (!found.has(path)) found.set(path, await invoke('media_data_url', { path }).catch(() => null));
      const data = found.get(path);
      // The URL stays for a file that is not embedded, and the banner names it.
      if (!data) {
        // The preview's last try for a missing file encodes the name twice.
        missing.add(localName(path, 2));
        continue;
      }
      const hash = source.indexOf('#');
      const fragment = hash < 0 ? '' : source.slice(hash);
      if (size + data.length + fragment.length > limits.embedded) {
        missing.add(localName(path, 1));
        continue;
      }
      size += data.length + fragment.length;
      element.setAttribute(name, data + fragment);
    }
  }
  return { content: template.innerHTML, missing: [...missing] };
}

// The Mac's sheets and margins for a PDF.
const sheets: Record<string, string> = { a4: '210mm 297mm', letter: '8.5in 11in', a3: '297mm 420mm' };

async function saveHTML(rendered: string, request: ExportRequest) {
  const { content, missing } = await embedMedia(rendered, request);
  if (!isCurrent(request)) return exportChanged(request);
  const { fonts } = request;
  let css = '';
  try {
    css = await standaloneCSS(request.theme);
  } catch {
    // A failed style read must not lose the document itself.
  }
  const paper = request.kind === 'pdf' ? request.paper || await invoke('default_paper') : '';
  const page = paper && `@page { size: ${sheets[paper] ?? sheets.a4}; margin: 15mm; }`;
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; font-src data:; img-src data: http: https:; media-src data: http: https:; object-src 'none'; base-uri 'none'; form-action 'none'">
<title>${escapeHTML(request.title)}</title>
<style>
${css}
:root {
  --body-font: ${fonts.body};
  --heading-font: ${fonts.heading};
  --code-font: ${fonts.code};
  --font-size: ${request.fontSize}px;
  --content-max-width: ${request.pageWidth};
}
html, body { margin: 0; }
${page}
${request.dark ? 'html { color-scheme: dark; }' : ''}
</style>
</head>
<body${request.dark ? ' class="dark-theme"' : ''}>
<div id="content">${content}</div>
</body>
</html>`;
  if (!isCurrent(request)) return exportChanged(request);
  // The content is fixed from here, including media, theme and font settings.
  clearRequest(request);
  const suggested = `${request.title.replace(/\.(md|markdown|txt)$/i, '')}.${request.kind}`;
  const saved = request.kind === 'pdf'
    ? await invoke('save_pdf', { html, suggested, paper })
    : await invoke('save_html', { html, suggested });
  if (!saved) return;
  const messages = [t('exported', saved)];
  if (missing.length > 0) messages.push(t('exportMissing', missing.join(', ')));
  // Rust remembers the file: this page must not name one by its path.
  const openExport = (inFolder: boolean) => void invoke('open_export', { inFolder }).catch(report);
  showBanner(messages.join(' '), [
    ['openExported', () => openExport(false)], ['showInFolder', () => openExport(true)], ['ok', () => {}],
  ]);
}

export const exportHTML = () => exportAs('html');
export const exportPDF = () => exportAs('pdf');

function exportAs(kind: ExportRequest['kind']) {
  const doc = getDoc();
  if (!doc) return;
  if (exportRequest && !isCurrent(exportRequest)) exportChanged(exportRequest);
  if (exportRequest) return;
  if (preview.isStopped) return showPreviewStopped();
  const { id: theme, dark } = currentTheme();
  const request = exportRequest = {
    id: ++lastExport, kind, revision: documentRevision(), title: displayName(doc), theme, dark,
    fonts: currentFontStacks(), fontSize: settings.fontSize,
    pageWidth: settings.pageWidthUnlimited ? 'none' : `${settings.pageWidth}px`,
    paper: settings.paper,
    rendering: false,
  };
  exportTimer = window.setTimeout(() => {
    if (clearRequest(request)) showBanner(t('exportTimedOut'), [['ok', () => {}]]);
  }, 30_000);
  flushRender();
  preview.callWithText('getHTML', request.id, request.revision, kind === 'print');
}

export function documentHTMLReceived(id: number, revision: string | null, content: string) {
  const request = exportRequest;
  if (request?.id !== id || request.rendering) return;
  if (!isCurrent(request) || revision !== request.revision) return exportChanged(request);
  if (request.kind === 'print') {
    clearRequest(request);
    preview.call('print', revision);
    return;
  }
  request.rendering = true;
  saveHTML(content, request).catch((error) => {
    // A failed destination still matters after the content was fixed.
    if (isCurrent(request) || exportRequest === null) report(error);
    clearRequest(request);
  });
}
