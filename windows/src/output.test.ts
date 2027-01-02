// @vitest-environment jsdom
// Export as HTML.
import { beforeAll, describe, expect, it, vi } from 'vitest';

import { t } from './i18n';
import { $, asked, backend, boot, doc, edit, fromPreview, held, press, sent, settle, shown, start, until } from './testing/app';

beforeAll(boot);

function clickExportHTML() {
  $('exportButton').click();
  [...document.querySelectorAll<HTMLButtonElement>('#exportMenu button')]
    .find((button) => button.textContent?.includes('HTML'))!.click();
}
const requests = () => sent.filter(({ call }) => call === 'getHTML').map(({ args }) => args[0]);
/** The frame's answer to the export asked for last. */
const answer = (
  html: string,
  id = requests().at(-1),
  revision = sent.find((message) => message.call === 'getHTML' && message.args[0] === id)?.args[1],
) => fromPreview('documentHTML', { id, html, revision });
function exportHTML(content: string) {
  clickExportHTML();
  answer(content);
}
const savedHTML = () => backend.calls.find(({ command }) => command === 'save_html')?.args as { html: string; suggested: string };

describe('export as HTML', () => {
  it('exports the visible window theme without changing the global one', async () => {
    const { chooseTheme } = await import('./appearance');
    await start();
    chooseTheme('nord');
    exportHTML('<p>x</p>');
    chooseTheme(null);
    await until(() => asked().includes('save_html'));
    expect(localStorage.getItem('theme')).toBeNull();
    expect(savedHTML().html).toContain('html { color-scheme: dark; }');
    expect(savedHTML().html).toContain('<body class="dark-theme">');
  });

  it('saves the rendered content once per request', async () => {
    await start('# A');
    clickExportHTML();
    expect(requests()).toHaveLength(1);
    // A second click while the first is pending does not open a second dialog.
    clickExportHTML();
    expect(requests()).toHaveLength(1);

    answer('<p>x</p>');
    await until(() => asked().includes('save_html'));
    // The sheet and its margins are a PDF's alone.
    expect(savedHTML().html).not.toContain('margin: 15mm');
    expect(asked()).not.toContain('default_paper');

    // Without a pending request the frame's message is ignored.
    backend.calls.length = 0;
    answer('<p>y</p>');
    await settle();
    expect(asked()).not.toContain('save_html');
  });

  it('does not save the recovered B page under the older A title', async () => {
    await start('# A');
    backend.events['preview-crashed']();
    clickExportHTML();
    backend.answers.open_dialog = () => doc('b.md', '# B');
    $('open').click();
    await until(() => shown() === '# B');
    fromPreview('ready');
    const recovered = sent.filter((message) => message.call === 'setContent').at(-1);
    const responseId = requests().at(-1);
    answer('<h1>B</h1>', responseId, recovered?.args[2]);
    expect(recovered?.args[0]).toBe('# B');
    await until(() => !$('banner').hidden || asked().includes('save_html'));
    expect(asked()).not.toContain('save_html');

    clickExportHTML();
    answer('<h1>B</h1>');
    await until(() => asked().includes('save_html'));
    expect(savedHTML().suggested).toBe('b.html');
  });

  it('can retry after the preview crashes while an export reply is pending', async () => {
    await start('# A');
    clickExportHTML();
    const first = requests().at(-1);
    backend.events['preview-crashed']();
    fromPreview('ready');
    clickExportHTML();
    const second = requests().at(-1);
    expect(second).not.toBe(first);

    answer('<p>old reply</p>', first);
    expect(asked()).not.toContain('save_html');
    answer('<p>new reply</p>', second);
    await until(() => asked().includes('save_html'));
    expect(savedHTML().html).toContain('<p>new reply</p>');
  });

  it('says when it takes too long, and never saves the late page as another document', async () => {
    await start('# A');
    $('banner').hidden = true;
    vi.useFakeTimers();
    clickExportHTML();
    vi.advanceTimersByTime(30_000);
    vi.useRealTimers();
    expect($('banner').hidden).toBe(false);
    expect($('banner').textContent).toContain(t('exportTimedOut'));

    backend.answers.open_dialog = () => doc('b.md', '# B');
    $('open').click();
    await settle();
    clickExportHTML();
    const [first, second] = requests();
    answer('<h1>A</h1>', first);
    await settle();
    expect(asked()).not.toContain('save_html');
    answer('<h1>B</h1>', second);
    await until(() => asked().includes('save_html'));
    expect(savedHTML().html).toContain('<div id="content"><h1>B</h1></div>');
    expect(savedHTML().suggested).toBe('b.html');
  });

  it.each([['getHTML', clickExportHTML], ['print', () => press('p', { ctrlKey: true, altKey: true })]])(
    'sends the last words typed before %s', async (call, run) => {
      await start('A');
      edit();
      press('Enter');
      sent.length = 0;
      run();
      expect(sent.map((message) => message.call).filter((name) => ['setContent', 'getHTML'].includes(name))).toEqual(['setContent', 'getHTML']);
      if (call === 'print') {
        expect(sent.some((message) => message.call === 'print')).toBe(false);
        answer('');
        expect(sent.some((message) => message.call === 'print')).toBe(true);
      }
      expect(sent.find((message) => message.call === 'setContent')?.args[0]).toBe(shown());
      // Sent once: nothing is left waiting.
      await new Promise((resolve) => setTimeout(resolve, 250));
      expect(sent.filter((message) => message.call === 'setContent')).toHaveLength(1);
      if (call === 'getHTML') answer('');
    });
});

describe('export as PDF', () => {
  const clickExportPDF = () => {
    $('exportButton').click();
    [...document.querySelectorAll<HTMLButtonElement>('#exportMenu button')]
      .find((button) => button.textContent?.includes('PDF'))!.click();
  };
  const savedPDF = () => backend.calls.find(({ command }) => command === 'save_pdf')?.args as { html: string; suggested: string; paper: string };

  it('hands the same standalone page to the host, under a .pdf name', async () => {
    await start('# A');
    backend.calls.length = 0;
    backend.answers.save_pdf = () => 'C:\\notes\\Night sky.pdf';
    clickExportPDF();
    answer('<p>printed</p>');
    await until(() => asked().includes('save_pdf'));
    expect(asked()).not.toContain('save_html');
    expect(savedPDF().suggested).toMatch(/\.pdf$/);
    expect(savedPDF().html).toContain('<div id="content"><p>printed</p></div>');
    expect(savedPDF().html).toContain("default-src 'none'");
    await until(() => !$('banner').hidden);
    expect($('banner').textContent).toContain('Exported to C:\\notes\\Night sky.pdf');
  });

  it.each([
    ['', 'letter', '8.5in 11in'],
    ['a3', 'a3', '297mm 420mm'],
    ['a9', 'a9', '210mm 297mm'],
  ])('takes the paper of the setting %j, and else of the region', async (stored, paper, size) => {
    localStorage.setItem('paper', stored);
    await start('# A');
    backend.answers.default_paper = () => 'letter';
    backend.calls.length = 0;
    clickExportPDF();
    answer('<p>x</p>');
    await until(() => asked().includes('save_pdf'));
    expect(savedPDF().paper).toBe(paper);
    // The last @page rule wins over the base stylesheet's.
    const { html } = savedPDF();
    expect(html.lastIndexOf('@page')).toBe(html.indexOf(`@page { size: ${size}; margin: 15mm; }`));
    localStorage.removeItem('paper');
  });

  it('says so when the page could not be printed', async () => {
    await start('# A');
    backend.answers.save_pdf = () => Promise.reject('pdf_failed');
    clickExportPDF();
    answer('<p>x</p>');
    await until(() => !$('banner').hidden);
    expect($('banner').textContent).toContain('The PDF could not be made');
  });
});

describe('after an export', () => {
  it('names the file it wrote', async () => {
    await start('# A');
    backend.answers.save_html = () => 'C:\\notes\\Night sky.html';
    exportHTML('<p>x</p>');
    await until(() => !$('banner').hidden);
    expect($('banner').textContent).toContain('Exported to C:\\notes\\Night sky.html');
  });

  it('opens the file or its folder, without naming a path to the host', async () => {
    const button = (label: string) => [...document.querySelectorAll<HTMLButtonElement>('#banner button')]
      .find((each) => each.textContent === label)!;
    await start('# A');
    backend.answers.save_html = () => 'C:\\notes\\a.html';
    for (const label of ['Open', 'Show in Folder']) {
      $('banner').hidden = true;
      exportHTML('<p>x</p>');
      await until(() => !$('banner').hidden);
      button(label).click();
    }
    expect(backend.calls.filter(({ command }) => command === 'open_export').map(({ args }) => args))
      .toEqual([{ inFolder: false }, { inFolder: true }]);

    backend.answers.open_export = () => Promise.reject(new Error('The file is gone'));
    exportHTML('<p>x</p>');
    await until(() => !$('banner').hidden);
    button('Open').click();
    await settle();
    expect($('banner').hidden).toBe(false);
    expect($('banner').textContent).toContain('The file is gone');
  });

  it('says nothing when the dialog was cancelled', async () => {
    await start('# A');
    exportHTML('<p>x</p>');
    await until(() => asked().includes('save_html'));
    await settle();
    expect($('banner').hidden).toBe(true);
  });
});

describe('the exported column', () => {
  it.each([['900', '0', '900px'], ['900', '1', 'none']])('width %s, unlimited %s is %s', async (width, unlimited, expected) => {
    localStorage.setItem('pageWidth', width);
    localStorage.setItem('pageWidthUnlimited', unlimited);
    await start('# A');
    exportHTML('<p>x</p>');
    await until(() => asked().includes('save_html'));
    const { html } = savedHTML();
    expect(html.slice(html.lastIndexOf(':root {'))).toContain(`--content-max-width: ${expected};`);
    localStorage.removeItem('pageWidth');
    localStorage.removeItem('pageWidthUnlimited');
  });
});

describe('export as HTML media', () => {
  it('embeds the file as it is on disk, not a redrawn frame of it', async () => {
    await start('# A');
    backend.answers.media_data_url = ({ path }) => (path === '/1/anim.gif' ? 'data:image/gif;base64,R0lG' : null);
    exportHTML('<img src="quikan-local://localhost/1/anim.gif">'
      + '<video poster="http://quikan-local.localhost/1/anim.gif"></video><img src="https://example.com/a.png">');
    await until(() => asked().includes('save_html'));
    const { html } = savedHTML();
    expect(html).toContain('<img src="data:image/gif;base64,R0lG">');
    expect(html).toContain('<video poster="data:image/gif;base64,R0lG">');
    expect(html).toContain('<img src="https://example.com/a.png">');
    expect(asked().filter((command) => command === 'media_data_url')).toHaveLength(1);
  });

  it('cancels if the document changes between two media reads', async () => {
    await start('# A');
    const media = held<unknown>();
    backend.answers.media_data_url = () => media.promise;
    exportHTML('<img src="quikan-local://localhost/1/first.png"><img src="quikan-local://localhost/1/second.png">');
    await until(() => asked().includes('media_data_url'));
    backend.answers.open_dialog = () => doc('b.md', '# B');
    const { open } = await import('./documents');
    await open('open_dialog');
    media.resolve('data:image/png;base64,AAAA');
    await settle();
    expect(asked().filter((command) => command === 'media_data_url')).toHaveLength(1);
    expect(asked()).not.toContain('save_html');
    expect($('banner').textContent).toContain(t('exportChanged'));
  });

  it('says so when the page cannot be put together', async () => {
    await start('# A');
    $('banner').hidden = true;
    // What V8 throws once the page outgrows a string.
    backend.answers.media_data_url = () => ({ toString() { throw new RangeError('Invalid string length'); } });
    exportHTML('<img src="quikan-local://localhost/1/a.png">');
    await until(() => !$('banner').hidden);
    expect($('banner').textContent).toContain('Invalid string length');
    expect(asked()).not.toContain('save_html');
  });

  it('keeps media fragments separate while embedding the same file once', async () => {
    await start('# A');
    backend.answers.media_data_url = () => 'data:video/mp4;base64,AAAA';
    exportHTML('<video src="quikan-local://localhost/1/a.mp4#t=20"></video><video src="quikan-local://localhost/1/a.mp4"></video>');
    await until(() => asked().includes('save_html'));
    const { html } = savedHTML();
    expect(html).toContain('src="data:video/mp4;base64,AAAA#t=20"');
    expect(html).toContain('src="data:video/mp4;base64,AAAA"');
    expect(asked().filter(command => command === 'media_data_url')).toHaveLength(1);
  });

  it('keeps the URL of media past the size cap and says it is missing', async () => {
    await start('# A');
    $('banner').hidden = true;
    backend.answers.media_data_url = () => 'data:video/mp4;base64,AAAA';
    backend.answers.save_html = () => 'C:/a.html';
    const { limits } = await import('./output');
    const cap = limits.embedded;
    limits.embedded = 40;
    exportHTML('<video src="quikan-local://localhost/1/a.mp4"></video><video src="quikan-local://localhost/1/b%2520c,.mp4"></video>');
    await until(() => !$('banner').hidden);
    limits.embedded = cap;
    const { html } = savedHTML();
    expect(html).toContain('<video src="data:video/mp4;base64,AAAA">');
    expect(html).toContain('<video src="quikan-local://localhost/1/b%2520c,.mp4">');
    expect($('banner').textContent).toContain(t('exportMissing', 'b%20c,.mp4'));
  });

  it('names the file as it is, and warns only about media that are really missing', async () => {
    await start('# A');
    backend.answers.save_html = () => 'C:\\x\\Cost $& $$5.html';
    exportHTML('<p>quikan-local://x and http://quikan-local.localhost/x</p>');
    await until(() => $('banner').textContent!.includes('Cost'));
    expect($('banner').textContent).toContain('Cost $& $$5.html');
    expect($('banner').textContent).not.toContain(t('exportMissing', ''));
    $('banner').hidden = true;
    exportHTML('<img alt="a > b" src="http://quikan-local.localhost/x.png">');
    await until(() => !$('banner').hidden);
    expect($('banner').textContent).toContain(t('exportMissing', 'x.png'));
  });

  it('names each file it could not embed once, as it is called on disk', async () => {
    await start('# A');
    $('banner').hidden = true;
    backend.answers.save_html = () => 'C:/a.html';
    const at = 'http://quikan-local.localhost';
    exportHTML(`<img src="${at}/3-1/img/%E5%A4%9C%20sky.png#top"><img src="${at}/3-1/img/%E5%A4%9C%20sky.png">
      <img src="${at}/3-1/%25E7%25BC%25BA.png"><img src="${at}/3-1/..%2Foutside.png"><img src="${at}/3-1/50%25.png">
      <video poster="${at}/3-1/poster.jpg"></video>`);
    await until(() => !$('banner').hidden);
    expect($('banner').textContent).toContain(': img/夜 sky.png, 缺.png, ../outside.png, 50%.png, poster.jpg');
  });

  it('says at once that a preview that stopped cannot print or export', async () => {
    await start('# A');
    const { preview } = await import('./panes');
    for (let i = 0; i < 4; i++) backend.events['preview-crashed']();
    expect(preview.isStopped).toBe(true);
    for (const run of [clickExportHTML, () => press('p', { ctrlKey: true, altKey: true })]) {
      $('banner').hidden = true;
      run();
      expect($('banner').hidden).toBe(false);
      expect($('banner').textContent).toContain(t('previewCrashed'));
    }
    preview.wake();
    fromPreview('ready');
    sent.length = 0;
    clickExportHTML();
    expect(requests()).toHaveLength(1);
    answer('<p>x</p>');
    await settle();
  });
});
