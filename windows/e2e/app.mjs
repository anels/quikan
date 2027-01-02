// Drives the built app through WebView2's debugging port (Windows only):
//   npx tauri build --debug --no-bundle && npm run e2e
// A build with an identifier of its own takes that as the second argument.
// It checks what unit tests cannot: that the preview frame is really isolated,
// and that opening, reloading, saving and closing work in the real window.
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { waitForDebugPort } from './debug-port.mjs';

const exe = resolve(process.argv[2] ?? 'src-tauri/target/debug/quikan.exe');
const root = mkdtempSync(join(tmpdir(), 'quikan-app-'));
const docs = join(root, 'docs');
mkdirSync(docs);
const file = join(docs, 'test.md');
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
writeFileSync(join(docs, 'ok.png'), png);
writeFileSync(join(docs, '中 文.png'), png);
writeFileSync(join(root, 'outside.png'), png);
writeFileSync(join(docs, 'other.md'), '# Second\n\nhello\n' + '\nmore\n'.repeat(80) + '\n<audio src="long.wav"></audio>\n');
// A minute of silence in 16-bit stereo, more than one answer to a player holds.
const wav = Buffer.alloc(44 + 60 * 176400);
wav.write('RIFF');
wav.writeUInt32LE(wav.length - 8, 4);
wav.write('WAVEfmt ', 8);
wav.writeUInt32LE(16, 16);
wav.writeUInt16LE(1, 20);
wav.writeUInt16LE(2, 22);
wav.writeUInt32LE(44100, 24);
wav.writeUInt32LE(176400, 28);
wav.writeUInt16LE(4, 32);
wav.writeUInt16LE(16, 34);
wav.write('data', 36);
wav.writeUInt32LE(wav.length - 44, 40);
writeFileSync(join(docs, 'long.wav'), wav);
const source = '\uFEFF# First\r\n\r\n==marked== note[^1]\r\n\r\n```mermaid\r\ngraph LR\r\n A-->B\r\n```\r\n\r\n'
  + '![ok](ok.png) ![outside](../outside.png) ![cjk](中%20文.png) [empty]()\r\n\r\n'
  + '![escape](..%2Foutside.png)\r\n\r\n```js\r\nlet a;\r\nlet b;\r\n```\r\n\r\n'
  + '> First paragraph\r\n>\r\n> Second paragraph\r\n\r\n'
  + 'filler\r\n\r\n'.repeat(60)
  + '[other](other.md)\r\n\r\n<script>window.PWNED=1</script><img src=x onerror="window.PWNED=2">\r\n\r\n[^1]: the note\r\n';
writeFileSync(file, source);

// The app adds the files opened here to the list this user sees; put it back at the end.
const appId = process.argv[3] ?? 'com.quikan.desktop';
const recentFile = join(process.env.APPDATA, appId, 'recent-files.json');
const recentBefore = existsSync(recentFile) ? readFileSync(recentFile) : null;
// The same for the texts last read, of which the app deletes the oldest.
const lastRead = join(process.env.LOCALAPPDATA, appId, 'last-read');
const lastReadBefore = join(root, 'last-read');
if (existsSync(lastRead)) cpSync(lastRead, lastReadBefore, { recursive: true, preserveTimestamps: true });
else mkdirSync(lastReadBefore);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0;
const check = (name, ok, detail = '') => {
  if (!ok) failed++;
  console.log(ok ? 'PASS' : 'FAIL', name, ok ? '' : String(detail));
};

const profile = join(root, 'profile');
const browserArguments = '--remote-debugging-port=0';
// GitHub runs the app elevated, where WebView2 ignores the variables below and follows only the machine's policies.
// Its machines are thrown away afterwards, so the policies are not removed.
if (process.env.RUNNER_ENVIRONMENT === 'github-hosted') {
  for (const [policy, value] of [['UserDataFolder', profile], ['AdditionalBrowserArguments', browserArguments]]) {
    const key = `HKLM\\SOFTWARE\\Policies\\Microsoft\\Edge\\WebView2\\${policy}`;
    const { status, stderr } = spawnSync('reg', ['add', key, '/v', basename(exe), '/d', value, '/f'], { encoding: 'utf8' });
    if (status !== 0) throw new Error(`could not set ${policy}: ${stderr}`);
  }
}
const app = spawn(exe, [file], {
  env: { ...process.env, WEBVIEW2_USER_DATA_FOLDER: profile, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: browserArguments },
});
const exited = new Promise((r) => app.on('exit', r));

async function connect() {
  const portFile = join(profile, 'EBWebView', 'DevToolsActivePort');
  const port = await waitForDebugPort(() => readFileSync(portFile, 'utf8'), sleep);
  if (!port) {
    throw new Error(`no debugging port; the app ${app.exitCode === null ? 'is running' : `exited with ${app.exitCode}`}, `
      + `its profile ${existsSync(profile) ? 'exists' : 'was not created'}`);
  }
  let page;
  for (let i = 0; i < 40 && !page; i++) {
    page = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((t) => t.type === 'page');
    if (!page) await sleep(250);
  }
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  let id = 0;
  const waiting = new Map();
  const contexts = [];
  const send = (method, params = {}, sessionId) => new Promise((r) => {
    waiting.set(++id, r);
    ws.send(JSON.stringify({ id, method, params, sessionId }));
  });
  // A closed app answers nothing: fail the calls still waiting instead of hanging.
  ws.onclose = () => { for (const done of waiting.values()) done({ error: { message: 'app closed' } }); };
  ws.onmessage = ({ data }) => {
    const m = JSON.parse(data);
    if (m.id) {
      const done = waiting.get(m.id);
      if (typeof done === 'function') done(m);
      waiting.delete(m.id);
      return;
    }
    if (m.method === 'Runtime.executionContextCreated') contexts.push({ id: m.params.context.id, sessionId: m.sessionId });
    if (m.method === 'Target.attachedToTarget') void send('Runtime.enable', {}, m.params.sessionId);
  };
  await send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true });
  await send('Runtime.enable');
  const run = async (ctx, expression) => {
    const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, contextId: ctx.id }, ctx.sessionId);
    if (r.error || r.result.exceptionDetails) throw new Error(r.error?.message ?? r.result.exceptionDetails.exception?.description);
    return r.result.result.value;
  };
  let top;
  let frame;
  // Crashing the preview takes its context along; the page that follows has another one.
  const find = async () => {
    frame = undefined;
    for (const ctx of [...contexts].reverse()) {
      const answer = Promise.race([run(ctx, 'location.href'), sleep(2000).then(() => '')]);
      const href = await answer.catch(() => '');
      if (href.includes('renderer.html')) frame ??= ctx;
      else if (href.includes('tauri.localhost')) top ??= ctx;
    }
  };
  // A busy machine can take long to start the preview, and then to draw.
  const findBoth = async () => {
    for (const end = Date.now() + 30000; Date.now() < end; await sleep(250)) {
      await find();
      if (top && frame) break;
    }
  };
  await findBoth();
  const crash = async () => {
    // A crashed page never answers this.
    void send('Page.crash', {}, frame.sessionId);
    await sleep(4000);
    await findBoth();
  };
  return { main: (e) => run(top, e), preview: (e) => run(frame, e), crash, send, close: () => ws.close() };
}

try {
  const { main, preview, crash, send, close } = await connect();
  const key = (k) => main(`window.dispatchEvent(new KeyboardEvent('keydown', { key: '${k}', ctrlKey: true }))`);
  const h1 = () => preview(`document.querySelector('h1')?.textContent`);
  const banner = () => main(`document.getElementById('banner').hidden ? '' : document.getElementById('banner').textContent`);
  const click = (selector) => main(`document.querySelector('${selector}').click()`);
  const type = async (text) => {
    await main(`document.querySelector('#editor .cm-content').focus()`);
    await send('Input.insertText', { text });
    await sleep(400);
  };
  const until = async (test, ms = 10000) => {
    for (const end = Date.now() + ms; ; await sleep(50)) {
      const value = await test();
      if (value || Date.now() > end) return value;
    }
  };
  // Opens a new document of the folder through a link, as a reader does.
  const openDoc = async (name, body = '') => {
    writeFileSync(join(docs, name + '.md'), '# ' + name + '\n\n' + body);
    await preview(`(() => { const a = document.createElement('a'); a.href = '${name}.md'; document.getElementById('content').append(a); a.click(); })()`);
    if (!(await until(async () => (await h1()) === name))) throw new Error(name + ' did not open');
    await preview('Quikan.whenDrawn().then(() => true)');
  };
  // Resizes the real window to this many CSS pixels inside, without activating it.
  const resize = async (width) => {
    const inner = await main('window.innerWidth');
    spawnSync('powershell', ['-NoProfile', '-Command', `
      Add-Type -Name S -Namespace Q -MemberDefinition '
        public struct R { public int l, t, r, b; }
        [DllImport("user32.dll")] public static extern bool GetWindowRect(System.IntPtr h, out R r);
        [DllImport("user32.dll")] public static extern bool GetClientRect(System.IntPtr h, out R r);
        [DllImport("user32.dll")] public static extern bool SetWindowPos(System.IntPtr h, System.IntPtr a, int x, int y, int w, int t, uint f);'
      $h = (Get-Process -Id ${app.pid}).MainWindowHandle
      $o = New-Object Q.S+R; $c = New-Object Q.S+R
      [void][Q.S]::GetWindowRect($h, [ref]$o); [void][Q.S]::GetClientRect($h, [ref]$c)
      $w = [int](($o.r - $o.l) + (${width} - ${inner}) * ($c.r - $c.l) / ${inner})
      [void][Q.S]::SetWindowPos($h, 0, 0, 0, $w, $o.b - $o.t, 0x16)`]); // NOMOVE | NOZORDER | NOACTIVATE
    if (!(await until(async () => Math.abs((await main('window.innerWidth')) - width) <= 2))) throw new Error('not resized to ' + width);
  };
  const image = (alt) => preview(`document.querySelector('img[alt="${alt}"]').naturalWidth`);

  // Every image: a pending one has no width, so it would pass the containment check below.
  if (!(await until(() => preview(`!!document.querySelector('.mermaid svg') && [...document.images].every((img) => img.complete)`), 30000))) {
    throw new Error('the document did not finish loading');
  }
  check('document renders', (await h1()) === 'First' && (await preview(`document.querySelectorAll('mark, .mermaid svg').length`)) === 2);
  check('image in the folder loads', (await image('ok')) === 1);
  check('image with a space and CJK name loads', (await image('cjk')) === 1);
  await preview(`[...document.querySelectorAll('a')].find(a => a.textContent === 'empty').click()`);
  await sleep(800);
  check('an empty link leaves the preview in place', (await preview(`document.querySelector('h1')?.textContent ?? ''`).catch(() => 'frame reloaded')) === 'First');
  check('image outside the folder does not', (await image('outside')) === 0 && (await image('escape')) === 0);
  check('document scripts do not run', (await preview(`window.PWNED ?? null`)) === null);
  check('the preview keeps its sandbox', (await main(`document.getElementById('preview').getAttribute('sandbox')`)) === 'allow-scripts allow-modals'
    && (await preview(`window.origin`)) === 'null');
  check('code lines are numbered', (await preview(`getComputedStyle(document.querySelector('.shiki .line'), '::before').content`)).includes('counter'));
  check('frame cannot reach the window', (await preview(`(() => { try { return typeof window.parent.document; } catch { return 'blocked'; } })()`)) === 'blocked');
  // Even a script that did run in the frame must not get a command through.
  const invoked = await preview(`(async () => {
    const invoke = window.__TAURI_INTERNALS__?.invoke;
    if (!invoke) return 'unreachable';
    const silent = new Promise((r) => setTimeout(() => r('unreachable'), 3000));
    return Promise.race([invoke('new_document').then(() => 'ran', () => 'unreachable'), silent]);
  })()`);
  await sleep(500);
  // Had the command run, Rust would now hold no file and have nothing to reload.
  const held = await main(`window.__TAURI_INTERNALS__.invoke('reload', { id: 1, fresh: false }).then((d) => d && d.name)`);
  check('frame cannot run app commands', invoked === 'unreachable' && held === 'test.md', `${invoked} ${held}`);

  writeFileSync(file, source.replace('# First', '# Changed'));
  check('reloads when the file changes', await until(async () => (await h1()) === 'Changed'), await h1());
  writeFileSync(file, source);
  await until(async () => (await h1()) === 'First');

  const stroke = () => preview(`document.querySelector('.mermaid svg style')?.textContent.slice(0, 600) ?? ''`);
  const theme = async (value) => {
    await main(`(() => { document.getElementById('themeButton').click(); document.querySelector('#themeMenu button[data-theme="${value}"]').click(); })()`);
    if (value !== 'system') await until(() => preview(`document.getElementById('theme-css').getAttribute('href') === 'themes/${value}.css'`));
    await preview('Quikan.whenDrawn().then(() => true)');
  };
  await theme('github-light');
  const light = await stroke();
  await theme('github-dark');
  check('diagrams follow a light/dark switch', await until(async () => !['', light].includes(await stroke())));
  await theme('system');
  await click('#themeButton');
  const over = await main(`(() => { const r = document.getElementById('preview').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.bottom - 20 }; })()`);
  for (const event of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type: event, button: 'left', clickCount: 1, ...over });
  check('a click into the document closes an open menu', await until(() => main(`document.getElementById('themeMenu').hidden`), 2000));

  const topOf = (selector) => main(`document.querySelector('${selector}').getBoundingClientRect().top`);
  await click('#menuSettings');
  const tabRow = [];
  for (const tab of ['general', 'appearance', 'reading', 'editor', 'markdown']) {
    await click(`.settings-tab[data-tab="${tab}"]`);
    tabRow.push(await topOf('.settings-header'));
  }
  check('the settings tabs stay in place', new Set(tabRow).size === 1, tabRow);
  await click('.settings-tab[data-tab="reading"]');
  await main(`(() => {
    const slider = document.getElementById('setReadingLineHeight');
    slider.value = '1.9';
    slider.dispatchEvent(new Event('input'));
  })()`);
  check('line height reaches paragraphs inside quotes', await until(() => preview(`(() => {
    const style = getComputedStyle(document.querySelector('blockquote p'));
    return Math.abs(parseFloat(style.lineHeight) / parseFloat(style.fontSize) - 1.9) < 0.01;
  })()`)));
  await click('#setWrapCodeBlocks');
  check('code wrapping reaches the sandboxed preview', await until(() => preview(`document.documentElement.hasAttribute('data-wrap-code')`)));
  await click('#restoreDefaults');
  check('restoring Reading turns wrapping back off', await until(() => preview(`!document.documentElement.hasAttribute('data-wrap-code')`)));
  await main(`document.getElementById('settings').close()`);

  // The last session's folder may be open; closing it here is not remembered.
  await click('#closeFolder');
  await main(`if (document.body.classList.contains('no-sidebar')) document.getElementById('sidebarToggle').click()`);
  await click('#tabFiles');
  const gap = (await topOf('#filesEmpty')) - (await topOf('.sidebar-tabs'));
  check('the folder hint is under the tabs', gap > 0 && gap < 60, gap);
  await click('#tabOutline');

  await key('e');
  await type('typed ');
  await key('s');
  // Windows can take the old file away a moment before the new one is in its place.
  const saves = (text) => until(() => { try { return readFileSync(file, 'utf8').includes(text); } catch { return false; } });
  await saves('typed ');
  const saved = readFileSync(file, 'utf8');
  check('saves, keeping BOM and CRLF', saved.startsWith('\uFEFF') && saved.includes('typed ') && !/(^|[^\r])\n/.test(saved));

  writeFileSync(file, saved.replace('# First', '# Outside'));
  await until(async () => (await main(`document.querySelector('#editor .cm-content').textContent`)).includes('Outside'));
  await type('after ');
  check('a reload keeps the cursor where it was', (await main(`document.querySelector('#editor .cm-content').textContent`)).includes('typed after '));
  await key('s');
  await saves('after ');

  const isFileChangeNotice = (message, buttons) => message.includes('The file was changed outside quikan.') && buttons === 2;
  const fileChangeNotice = async () => isFileChangeNotice(await banner(), await main(`document.querySelectorAll('#banner button').length`));
  check('an unrelated banner cannot satisfy the conflict check', !isFileChangeNotice('Exported a file', 2));
  await type('mine ');
  writeFileSync(file, '# theirs\r\n');
  check('asks about an outside change', await until(fileChangeNotice));
  await click('#banner button:nth-of-type(2)');
  await key('s');
  const saveConflict = async () => (await banner()).includes('The file on disk changed or was removed since it was read.')
    && await main(`document.querySelectorAll('#banner button').length === 3`);
  check('does not overwrite it silently', (await until(saveConflict)) && readFileSync(file, 'utf8') === '# theirs\r\n');
  await click('#banner button:nth-of-type(3)');

  await preview(`window.scrollTo(0, 1e6)`);
  await preview(`document.querySelector('a[href="other.md"]')?.click()`);
  await until(() => main(`document.getElementById('confirm').open`));
  await main(`document.getElementById('confirm').dispatchEvent(new Event('cancel'))`);
  check('asks before leaving unsaved changes', await main(`document.getElementById('confirm').open`));
  const blocked = (event) => main(`(() => { const e = ${event}; return e.defaultPrevented; })()`);
  check('the web view cannot reload over that question', await blocked(`new KeyboardEvent('keydown', { key: 'F5', cancelable: true }); window.dispatchEvent(e)`));
  check('no page menu with Refresh', await blocked(`new MouseEvent('contextmenu', { bubbles: true, cancelable: true }); document.querySelector('header').dispatchEvent(e)`));
  await click('#confirm button[value=discard]');
  check('a Markdown link opens in the app', await until(async () => (await h1()) === 'Second'), await h1());
  check('the next document starts at its top', (await preview(`window.scrollY`)) === 0);
  check('discard writes nothing', readFileSync(file, 'utf8') === '# theirs\r\n');
  check('remembers the files it opened, last one first',
    JSON.parse(readFileSync(recentFile, 'utf8')).slice(0, 2).map((path) => path.split('\\').pop()).join() === 'other.md,test.md');

  const seeked = await preview(`(async () => {
    const audio = document.querySelector('audio');
    audio.preload = 'auto';
    if (audio.readyState < 1) await new Promise((r) => { audio.onloadedmetadata = r; setTimeout(r, 5000); });
    audio.currentTime = 40;
    await new Promise((r) => { audio.onseeked = r; setTimeout(r, 5000); });
    return [audio.duration, audio.seekable.length && audio.seekable.end(0), audio.currentTime].join();
  })()`);
  check('sound can be moved to any place', seeked === '60,60,40', seeked);

  // Heights off screen are estimates, so the place is the block at the top, not a number of pixels.
  const place = () => preview(`[...document.getElementById('content').children].findIndex((e) => e.getBoundingClientRect().bottom > 1)`).catch(String);
  await preview(`window.scrollTo(0, 900)`);
  check('saves the reading place before crashing the preview', await until(() => main(`
    Object.entries(JSON.parse(localStorage.getItem('readingPositions') || '{}'))
      .some(([path, saved]) => path.toLowerCase().endsWith('other.md') && saved.ratio > 0)
  `)));
  const reading = await place();
  await crash();
  check('the preview comes back after a crash', await until(async () => (await h1().catch(String)) === 'Second'), await h1().catch(String));
  check('and shows the place being read', reading > 5 && await until(async () => (await place()) === reading), `${await place()}, not ${reading}`);

  // With real input, as the web view has a Back of its own for the links followed inside the preview.
  const altArrow = (key, code) => send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key, code: key, windowsVirtualKeyCode: code, modifiers: 1 });
  const sideButton = async (button) => {
    const at = { x: await main('innerWidth / 2'), y: await main('innerHeight / 2'), button, clickCount: 1 };
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', ...at });
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...at });
  };
  await openDoc('back', '[far](#far)\n\n' + 'A paragraph.\n\n'.repeat(80) + '## Far\n\n' + 'A paragraph.\n\n'.repeat(80));
  await preview(`document.querySelector('a[href="#far"]').click()`);
  const jumped = await until(() => preview('scrollY > 500'));
  await sleep(500);
  await sideButton('back');
  const top = await until(() => preview('scrollY === 0'), 3000);
  await sleep(500);
  check('a side button of the mouse goes back inside the page', jumped && top && (await preview('scrollY')) === 0 && (await h1()) === 'back',
    JSON.stringify({ jumped, top, scrollY: await preview('scrollY'), h1: await h1() }));
  await sideButton('forward');
  check('and forward again', await until(() => preview('scrollY > 500'), 3000), await preview('scrollY'));
  await sleep(500);
  await altArrow('ArrowLeft', 37);
  await until(() => preview('scrollY === 0'), 3000);
  await altArrow('ArrowLeft', 37);
  await until(async () => (await h1()) === 'Second', 5000);
  await sleep(1000);
  check('Alt+Left goes back to the last document, where it was left', (await h1()) === 'Second' && (await place()) === reading,
    `${await h1()} at ${await place()}, not ${reading}`);
  await altArrow('ArrowRight', 39);
  check('Alt+Right goes forward', await until(async () => (await h1()) === 'back', 5000), await h1());
  await sleep(500);
  await altArrow('ArrowLeft', 37);
  await until(async () => (await h1()) === 'Second', 5000);
  await sleep(500);

  await openDoc('meta');
  writeFileSync(join(docs, 'meta.md'), '---\ntitle: Ridge\ntags: [sky, lake]\n---\n\n# With metadata\n');
  await until(async () => (await h1()) === 'With metadata');
  const metadata = () => preview(`document.querySelector('body > .quikan-front-matter')?.innerText.replace(/\\s+/g, ' ').trim() ?? ''`);
  const hidden = await metadata();
  await click('#setFrontMatter');
  await until(metadata);
  const table = await metadata();
  await click('#setFrontMatter');
  check('the setting shows the front matter as a table, and hides it again',
    hidden === '' && table === 'title Ridge tags sky, lake' && await until(async () => (await metadata()) === ''), JSON.stringify({ hidden, table }));
  await altArrow('ArrowLeft', 37);
  await until(async () => (await h1()) === 'Second', 5000);
  await sleep(500);

  const section = (line) => `\n\n## One\n\n${line}\n\n## Two\n\nmore\n`;
  await openDoc('folds', section('hidden line'));
  const isHidden = () => preview(`document.querySelector('#one + p').getClientRects().length === 0`);
  await preview(`document.querySelector('#one > .quikan-fold-button').click()`);
  const folds = { clicked: await isHidden() };
  writeFileSync(join(docs, 'folds.md'), '# folds' + section('changed line'));
  await until(() => preview(`document.querySelector('#one + p').textContent === 'changed line'`));
  folds.afterReload = await isHidden();
  await key('f');
  await main(`(() => { const box = document.activeElement; box.value = 'changed'; box.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  folds.found = await until(async () => !(await isHidden()));
  await main(`document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
  check('a section folds, stays so on a reload, and opens for a search hit', folds.clicked && folds.afterReload && folds.found, JSON.stringify(folds));
  await altArrow('ArrowLeft', 37);
  await until(async () => (await h1()) === 'Second', 5000);
  await sleep(500);

  // A file dialog must own the window, or text typed behind it gets lost.
  const modal = `
    Add-Type -Name W -Namespace Q -MemberDefinition '
      [DllImport("user32.dll")] public static extern bool IsWindowEnabled(System.IntPtr h);
      [DllImport("user32.dll")] public static extern System.IntPtr GetWindow(System.IntPtr h, uint c);
      [DllImport("user32.dll")] public static extern bool PostMessage(System.IntPtr h, uint m, System.IntPtr w, System.IntPtr l);'
    $window = (Get-Process -Id ${app.pid}).MainWindowHandle
    Start-Sleep -Milliseconds 2500
    [Q.W]::IsWindowEnabled($window)
    $dialog = [Q.W]::GetWindow($window, 6)
    if ($dialog -ne $window) { [void][Q.W]::PostMessage($dialog, 0x10, 0, 0) }`;
  const probe = spawn('powershell', ['-NoProfile', '-Command', modal]);
  let enabled = '';
  probe.stdout.on('data', (d) => { enabled += d; });
  const probed = new Promise((r) => probe.on('exit', r));
  await sleep(1200);
  await click('#open');
  await probed;
  await sleep(800);
  check('the open dialog blocks the window', enabled.trim() === 'False', enabled);

  const closeWindow = () => spawnSync('powershell', ['-NoProfile', '-Command', `(Get-Process -Id ${app.pid}).CloseMainWindow()`]);
  await key('e');
  await sleep(300);
  await main(`document.querySelector('#editor .cm-content').focus()`);
  const undo = { modifiers: 2, key: 'z', code: 'KeyZ', windowsVirtualKeyCode: 90 };
  await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...undo });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', ...undo });
  await sleep(600);
  // CodeMirror changes which lines it renders when the caret scrolls back into view.
  const firstLine = () => main(`document.querySelector('#editor .cm-line').textContent`);
  const unsaved = () => main(`document.getElementById('title').textContent.includes('•')`);
  check('undo never brings back the previous file', (await firstLine()) === '# Second');

  // Change preferences from another window without taking focus from the IME.
  await send('Input.imeSetComposition', { text: 'に', selectionStart: 1, selectionEnd: 1 });
  const editorSettings = (wrap, size) => main(`(() => {
    for (const [key, value] of [['editorWordWrap', '${wrap}'], ['editorFontSize', '${size}']]) {
      localStorage.setItem(key, value);
      window.dispatchEvent(new StorageEvent('storage', { key, newValue: value }));
    }
  })()`);
  await editorSettings('0', '23');
  check('live editor settings keep marked text', (await firstLine()) === 'に# Second');
  await send('Input.insertText', { text: '日' });
  check('composition commits once', await until(async () => (await firstLine()) === '日# Second' && await unsaved()));
  await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...undo });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', ...undo });
  check('composition undoes once', await until(async () => (await firstLine()) === '# Second' && !(await unsaved())));
  await editorSettings('1', '0');

  const changed = () => preview(`[...document.querySelectorAll('.quikan-changed')].map((e) => e.textContent.trim()).join()`);
  const reread = async (body) => {
    await openDoc('between');
    await openDoc('reread', body);
    await until(changed, 3000);
    return changed();
  };
  check('a file read for the first time has no marks', (await reread('one\n\ntwo\n')) === '');
  const marks = [await reread('one\n\nnew\n')];
  // The reader sees the change, and leaves.
  await sleep(1500);
  marks.push(await reread('one\n\nnew\n\nmore\n'));
  check('marks what changed since the file was last read', marks.join(' / ') === 'new / more', marks.join(' / '));
  // Minimized, the page must know that nobody sees it. 7 minimizes and 4 restores, without activating.
  const handle = spawnSync('powershell', ['-NoProfile', '-Command', `(Get-Process -Id ${app.pid}).MainWindowHandle`]).stdout.toString().trim();
  const showWindow = async (how) => {
    spawnSync('powershell', ['-NoProfile', '-Command', `
      Add-Type -Name M -Namespace Q -MemberDefinition '[DllImport("user32.dll")] public static extern bool ShowWindow(System.IntPtr h, int n);'
      [void][Q.M]::ShowWindow([System.IntPtr]${handle}, ${how})`]);
    await sleep(500);
    return preview('document.hidden');
  };
  const hiddenPage = [await showWindow(7), await showWindow(4)];
  check('a minimized window hides its page', hiddenPage.join() === 'true,false', hiddenPage);
  // 6 minimizes and 9 restores, and the restored window gets the focus.
  const titleAfter = async (mode) => {
    chmodSync(join(docs, 'reread.md'), mode);
    await showWindow(6);
    await showWindow(9);
    await sleep(500);
    const title = await main(`document.getElementById('title').textContent`);
    await main(`document.querySelector('#editor .cm-content').focus()`);
    await send('Input.insertText', { text: 'typed' });
    await sleep(300);
    return `${title} ${await main(`document.querySelector('#editor .cm-content').textContent.includes('typed')`)}`;
  };
  await key('e');
  await sleep(300);
  const access = [await titleAfter(0o444), await titleAfter(0o666)];
  await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...undo });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', ...undo });
  await key('e');
  await sleep(300);
  check('a file made read-only while another app was in front is locked, and unlocked again',
    access.join() === 'reread.md (Read-only) false,reread.md true', access);
  const f7 = () => preview(`(() => { const e = new KeyboardEvent('keydown', { key: 'F7', cancelable: true }); window.dispatchEvent(e); return e.defaultPrevented; })()`);
  check('F7 in the preview belongs to the app', await f7());

  await openDoc('diagrams', '```mermaid\ngraph LR\n A-->B\n```\n\n```mermaid\nnotadiagram\n```\n');
  const diagrams = await preview(`[...document.querySelectorAll('.mermaid')].map((e) =>
    [!!e.querySelector('svg'), e.querySelector('.mermaid-error-source')?.textContent.trim() ?? null])`);
  check('a broken diagram shows its source, next to one that is drawn',
    JSON.stringify(diagrams) === '[[true,null],[false,"notadiagram"]]', JSON.stringify(diagrams));

  // Paragraphs that wrap to different numbers of rows: the editor's estimate of their heights is wrong.
  let long = '';
  for (let i = 3; i <= 3000; i += 2) long += 'L' + i + ' ' + 'some ordinary words '.repeat((i * 7919) % 41) + '\n\n';
  const editorLine = () => main(`(() => { const top = document.querySelector('#editor .cm-scroller').getBoundingClientRect().top;
    const line = [...document.querySelectorAll('#editor .cm-line')].find((e) => e.getBoundingClientRect().bottom > top + 1 && /^L[0-9]/.test(e.textContent));
    return line ? parseInt(line.textContent.slice(1), 10) : null; })()`);
  // The line at the top of the preview: a jump into a long page can stop a little short of the one asked for.
  const readLine = () => preview(`parseInt([...document.querySelectorAll('#content p')].find((p) => p.getBoundingClientRect().bottom > 1).textContent.slice(1), 10)`);
  const shown = [];
  for (const asked of [1501, 2101, 2701]) {
    // A document of its own each time: the heights are known once a place was shown.
    await openDoc('long-' + asked, long);
    await preview(`[...document.querySelectorAll('#content p')].find((p) => p.textContent.startsWith('L${asked} ')).scrollIntoView()`);
    await sleep(500);
    const read = await readLine();
    await send('Emulation.setCPUThrottlingRate', { rate: 4 });
    // Busy from the next task on, so that the preview's line arrives before the editor has measured its lines, as on a slow machine.
    await main(`new Promise((done) => {
      const next = new MessageChannel();
      next.port1.onmessage = () => { for (const end = performance.now() + 200; performance.now() < end;); done(); };
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'e', ctrlKey: true }));
      next.port2.postMessage(0);
    })`);
    await sleep(600);
    shown.push([asked, read, await editorLine()]);
    await send('Emulation.setCPUThrottlingRate', { rate: 1 });
  }
  check('the editor opens at the line being read', shown.every(([, read, line]) => line === read), JSON.stringify(shown));
  console.log('asked, read, editor', JSON.stringify(shown));

  // From the preview, where the reader's focus is: the shim must pass the key on.
  await preview(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'F1', cancelable: true }))`);
  const helpShown = await until(async () => (await h1()) === 'quikan Help');
  const helpPage = helpShown ? await preview(`document.getElementById('content').textContent`) : '';
  check('F1 shows the help page in Windows wording', helpShown && helpPage.includes('Ctrl+O') && !/[⌘⌥⇧⌃]|win:/.test(helpPage)
    && (await main(`document.getElementById('title').textContent`)) === 'quikan Help', helpPage.slice(0, 200));
  // The help page has no folder to open links from: go back through the recent files.
  await key('k');
  await main(`(() => { const field = document.getElementById('paletteInput'); field.value = 'diagrams.md'; field.dispatchEvent(new Event('input')); })()`);
  await until(async () => (await main(`document.getElementById('paletteList').textContent`)).includes('diagrams.md'));
  const offered = await main(`document.getElementById('paletteList').textContent`);
  await main(`document.getElementById('paletteInput').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))`);
  if (!(await until(async () => (await main(`document.getElementById('title').textContent`)).startsWith('diagrams.md')))) throw new Error('did not leave the help page: ' + offered + ' | ' + await banner());
  await preview('Quikan.whenDrawn().then(() => true)');

  // A link in a drawing is not an HTML link, so the shim sees it before quikan.js does.
  await openDoc('drawing', '<svg width="200" height="40"><a href="#far"><text x="4" y="24">jump</text></a></svg>\n\n'
    + 'filler\n\n'.repeat(80) + '## far\n\n' + 'after\n\n'.repeat(60));
  await preview(`document.querySelector('#content svg a text').dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window }))`);
  const far = await until(() => preview(`(() => { const top = document.getElementById('far')?.getBoundingClientRect().top; return scrollY > 200 && top !== undefined && Math.abs(top) < 80; })()`), 4000);
  check('a link in a drawing goes to its place on the page', far && (await h1()) === 'drawing', JSON.stringify({ scrollY: await preview('scrollY') }));

  // Below 700 px the editor hides the preview. A diagram typed then must still be drawn right.
  const typedDiagram = async (width) => {
    await openDoc('typed-' + width);
    await resize(width);
    await key('e');
    await sleep(300);
    const hidden = await main(`document.getElementById('preview').hidden`);
    // Print and export use the page as it is laid out, also while it is out of sight.
    await preview(`window.__print = window.print; window.print = () => { window.__printed = [innerWidth, Math.round(document.querySelector('h1').getBoundingClientRect().width)]; }`);
    await main(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'p', ctrlKey: true, altKey: true }))`);
    const printed = await until(() => preview('window.__printed'), 3000);
    await preview('window.print = window.__print');
    await type('```mermaid\ngraph LR\n  A[Start here]-->B[Then go there]\n```\n');
    await until(() => preview(`!!document.querySelector('.mermaid svg')`));
    await resize(1100);
    const size = await preview(`(() => { const r = document.querySelector('.mermaid svg').getBoundingClientRect(); return [Math.round(r.width), Math.round(r.height)]; })()`);
    await key('s');
    await until(async () => !(await main(`document.getElementById('title').textContent`)).includes('•'));
    return { hidden, size, printed };
  };
  const wide = await typedDiagram(1100);
  const narrow = await typedDiagram(650);
  check('a diagram typed while the preview is hidden has its normal size',
    narrow.hidden && !wide.hidden && wide.size[0] > 100 && Math.abs(narrow.size[0] - wide.size[0]) < 5, JSON.stringify({ wide, narrow }));

  check('a hidden preview is laid out when it is printed', narrow.printed && narrow.printed[0] > 300 && narrow.printed[1] > 100
    && wide.printed && wide.printed[1] > 100, JSON.stringify({ wide: wide.printed, narrow: narrow.printed }));

  await type('closing ');
  check('new text marks the document unsaved', await unsaved());
  closeWindow();
  await until(() => main(`document.getElementById('confirm').open`));
  check('closing with changes asks first', app.exitCode === null && (await main(`document.getElementById('confirm').open`)));
  await click('#confirm button[value=discard]');
  close();
  check('discard then closes', await Promise.race([exited.then(() => true), sleep(5000).then(() => false)]));
} catch (error) {
  check('run completed', false, error.stack ?? error);
} finally {
  if (app.exitCode === null) app.kill();
  await sleep(1500);
  if (recentBefore) writeFileSync(recentFile, recentBefore);
  else rmSync(recentFile, { force: true });
  if (existsSync(lastRead)) {
    const known = new Set(readdirSync(lastReadBefore));
    for (const name of readdirSync(lastRead)) if (!known.has(name)) rmSync(join(lastRead, name));
    cpSync(lastReadBefore, lastRead, { recursive: true, preserveTimestamps: true });
  }
  // The web view's processes can hold the profile a little longer than the app lives.
  rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
}
process.exit(failed ? 1 : 0);
