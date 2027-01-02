const path = require('path');
const { JSDOM, VirtualConsole } = require('jsdom');
const assert = require('assert');

const WEB_DIR = prepareWebDir(false);
const WEB_DIR_SHIKI = prepareWebDir(true);

function prepareWebDir(keepShiki) {
  const fs = require('fs'), os = require('os');
  const src = path.join(__dirname, '..', 'Web');
  const dst = fs.mkdtempSync(path.join(os.tmpdir(), 'quikan-e2e-'));
  process.on('exit', () => fs.rmSync(dst, { recursive: true, force: true }));
  fs.cpSync(src, dst, { recursive: true });
  // shiki and mermaid (which needs drawing APIs jsdom lacks) are removed per
  // page, so the default pages test the fallback path; the lazy-highlight
  // test keeps the real Shiki bundle.
  const removed = keepShiki ? ['vendor/mermaid.min.js'] : ['vendor/shiki.bundle.js', 'vendor/mermaid.min.js'];
  for (const f of removed) {
    fs.rmSync(path.join(dst, f), { force: true });
  }
  return dst;
}

// A stand-in Mermaid (the real one needs drawing APIs jsdom lacks): it loads
// like the real script, on demand, and "draws" by putting an <svg> in place.
// Like the real library it marks a node processed before its turn comes and keeps
// going after one fails; the failed node is wiped on purpose, so the test
// pins that the shown source comes from mermaidSources, not from leftovers.
// Without suppressErrorRendering the real one leaves its own error picture there.
// Each loaded copy draws one diagram after another, whichever call asked for it, so one
// that waits for a picture (HANGS) stops the rest. window.__pictureCame() lets it go on.
const WEB_DIR_FAKE_MERMAID = prepareWebDir(false);
require('fs').writeFileSync(path.join(WEB_DIR_FAKE_MERMAID, 'vendor', 'mermaid.min.js'),
  'window.mermaid = { initialize: function (o) { this.options = o; }, run: function (o) {' +
  ' var picture = this.options.suppressErrorRendering ? "" : "<svg></svg>";' +
  ' var nodes = o.nodes.filter(function (n) { return !n.getAttribute("data-processed"); });' +
  ' nodes.forEach(function (n) { n.setAttribute("data-processed", "true"); });' +
  ' var hanging = nodes.find(function (n) { return /HANGS/.test(n.textContent); });' +
  ' return this.queue = Promise.resolve(this.queue).catch(function () {}).then(function () {' +
  '  if (!hanging) { return; }' +
  '  return new Promise(function (go) { window.__pictureCame = go; }).then(function () { hanging.innerHTML = "<svg></svg>"; });' +
  ' }).then(function () { return new Promise(function (done, fail) { setTimeout(function () {' +
  ' var first = null;' +
  ' nodes.forEach(function (n) {' +
  '  if (n === hanging) { return; }' +
  '  var text = n.textContent;' +
  '  if (/BROKEN/.test(text)) { n.innerHTML = picture; first = first || new Error("Parse error on line 2: " + text); return; }' +
  '  n.innerHTML = "<svg></svg>";' +
  ' });' +
  ' if (first) { fail(first); } else { done(); } }, 50); }); }); } };');

const settle = ms => new Promise(r => setTimeout(r, ms));

// Polls until `condition` returns a truthy value and returns it; a condition
// that throws counts as not yet. Use it for anything that should appear.
async function waitFor(condition, label, timeout = 3000) {
  const end = Date.now() + timeout;
  let failure = null;
  for (;;) {
    let value;
    try { value = condition(); failure = null; } catch (e) { value = undefined; failure = e; }
    if (value) return value;
    if (Date.now() > end) {
      throw new Error('timed out waiting for ' + label + (failure ? ' (last check threw: ' + failure + ')' : ''));
    }
    await settle(10);
  }
}

// Loading the real 2.6 MB Shiki bundle in jsdom can take seconds on a slow runner.
const SHIKI_LOAD = 15000;

// The only fixed waits left. Each one checks that nothing more happens (a late
// render, a correction that should have stopped, a handler that must not run),
// which no condition can wait for, so it gives the page this long to misbehave.
const quietPeriod = ms => settle(ms);

// For a value the page keeps correcting on later frames (scroll positions, the
// current search hit): it often matches at once, so waiting for the match alone
// proves nothing. Wait for it, then give the corrections `hold` ms to move it
// away again, and check that it stayed.
async function settlesAt(read, expected, label, hold) {
  await waitFor(() => read() === expected, label);
  await quietPeriod(hold);
  assert.strictEqual(read(), expected, label + ': moved away again');
}

// The pages the running test has opened, each with the errors it reported.
const pages = [];

// Above the longest test, so that only a body that will never finish reaches it.
const TEST_TIMEOUT = 60000;

// Runs a test body and returns what made it fail, or null. An error on any page
// it opened counts. The renderer still runs frames and timers after setContent
// resolves (heading report, search refresh), so an error it throws there
// arrives a little later: give it that long before looking.
async function failureOf(body, timeout = TEST_TIMEOUT) {
  let timer;
  try {
    await Promise.race([body(), new Promise((_, fail) => {
      timer = setTimeout(() => fail(new Error(`test still running after ${timeout} ms`)), timeout);
    })]);
    if (pages.length) await quietPeriod(100);
    const errors = pages.flatMap(page => page.errors);
    return errors.length ? new Error('unexpected page errors: ' + errors.join(' || ')) : null;
  } catch (e) {
    return e || new Error('threw ' + e);
  } finally {
    clearTimeout(timer);
    for (const { w } of pages.splice(0)) w.close();
  }
}

async function freshPage(opts) {
  const webDir = opts && opts.fakeMermaid ? WEB_DIR_FAKE_MERMAID : opts && opts.shiki ? WEB_DIR_SHIKI : WEB_DIR;
  const errors = [];
  const vc = new VirtualConsole();
  // Only the scripts removed above may fail to load; every other page error counts.
  vc.on('jsdomError', e => { if (!/Could not load.*(?:shiki|mermaid)/.test(String(e))) errors.push(String(e.detail || e)); });
  vc.on('error', (...a) => errors.push(a.join(' ')));
  const dom = await JSDOM.fromFile(webDir + '/renderer.html', {
    resources: 'usable', runScripts: 'dangerously', pretendToBeVisual: true, virtualConsole: vc,
    // jsdom has no layout to observe. __resized() stands for one that changed the page's size.
    beforeParse: window => { window.ResizeObserver = class { constructor(resized) { window.__resized = resized; } observe() {} }; },
  });
  const w = dom.window;
  pages.push({ w, errors });
  await new Promise(r => w.addEventListener('load', r));
  // jsdom has no boxes at all; without a layout of its own a test sees one per displayed element.
  w.eval(`Element.prototype.getClientRects = function () {
    return this.isConnected && !this.closest('[hidden], style, #content:not(.quikan-force-render) > .quikan-folded:not(.quikan-measured)') ? [this.getBoundingClientRect()] : [];
  };`);
  w.eval(`window.__cap = {headingsExtracted:[],currentHeadingChanged:[],renderComplete:[],renderFailed:[],searchResultsChanged:[],readingPositionSaved:[],jumped:[],scrollSync:[],changesSeen:[],taskToggled:[]};
    window.webkit = { messageHandlers: new Proxy({}, { get: (t, name) => ({ postMessage: m => { if (window.__cap[name]) window.__cap[name].push(m); } }) }) };`);
  return { w };
}

// setContent resolves once the render is in the page.
async function render(w, markdown) {
  await w.eval(`Quikan.setContent(${JSON.stringify(markdown)})`);
}

// Rendering source(4 * n) may take about four times as long as source(n), not the
// sixteen times of a pattern that backtracks. A fixed limit in milliseconds would
// fail on a busy machine instead. The best of five rounds drops most of the noise.
async function rendersInLinearTime(w, source, n, label) {
  const best = { [n]: Infinity, [4 * n]: Infinity };
  // On a busy machine every one of a few rounds can be slow; a slow pattern stays slow in all.
  const isLinear = () => best[4 * n] <= 8 * best[n] + 50;
  for (let round = 0; round < 5 || (round < 20 && !isLinear()); round++) {
    for (const size of [n, 4 * n]) {
      await render(w, 'Something else, so that nothing is reused.\n');
      const started = performance.now();
      await render(w, source(size));
      best[size] = Math.min(best[size], performance.now() - started);
    }
  }
  assert.ok(isLinear(), `${label}: ${best[n].toFixed(1)} ms, and ${best[4 * n].toFixed(1)} ms for four times as much`);
}

function slugReference(text) { // the expected slug rule, written out independently of quikan-text.js
  return text.toLowerCase().replace(/[^\p{L}\p{N}\p{M}_\s-]+/gu, '').replace(/\s+/g, '-').replace(/-+/g, '-').replace(/^-+|-+$/g, '');
}

let pass = 0, fail = 0;
async function test(name, fn) {
  const e = await failureOf(fn);
  if (!e) { console.log('PASS', name); pass++; }
  else { console.log('FAIL', name, '\n   ', String(e).split('\n').slice(0, 4).join('\n    ')); fail++; }
}

// For the layout and reading tests: the top-level blocks stacked vertically,
// 100px each unless heightOf says otherwise (a page-side function body over
// `el`), with a window that scrolls over them. An element that is not displayed
// has no box and measures zero. What a closed <details> hides has a box, as in
// Chromium, or none with boxlessDetails, as in a WebKit that does not lay it out.
function fakeLayout(w, heightOf, { boxlessDetails = false } = {}) {
  w.eval(`
    window.__y = 0;
    const undisplayed = function (el) {
      const up = el.parentElement;
      return el.hidden || el.tagName === 'STYLE' || el.matches('#content:not(.quikan-force-render) > .quikan-folded:not(.quikan-measured)')
        || (${boxlessDetails} && up && up.tagName === 'DETAILS' && !up.open && el.tagName !== 'SUMMARY')
        || (up !== null && undisplayed(up));
    };
    window.__height = function (el) { if (undisplayed(el) || el.matches('.quikan-measured.quikan-folded')) { return 0; } ${heightOf || 'return 100;'} };
    Object.defineProperty(window, 'scrollY', { configurable: true, get: () => window.__y });
    // The front matter stands before #content.
    const above = () => document.querySelector('body > .quikan-front-matter');
    const total = () => [above(), ...document.getElementById('content').children].reduce((n, el) => n + (el ? __height(el) : 0), 0);
    Object.defineProperty(document.documentElement, 'scrollHeight', { configurable: true, get: total });
    window.scrollTo = function (a, b) {
      const end = Math.max(0, total() - window.innerHeight);
      window.__y = Math.min(end, Math.max(0, typeof a === 'object' ? a.top : b));
      window.dispatchEvent(new Event('scroll'));
    };
    Element.prototype.getBoundingClientRect = function () {
      const content = document.getElementById('content');
      let top = above() ? __height(above()) : 0;
      if (above() && above().contains(this)) { return { top: -__y, bottom: top - __y, height: top }; }
      if (undisplayed(this)) { return { top: 0, bottom: 0, height: 0 }; }
      if (this === content) { return { top: -__y, bottom: total() - __y, height: total() }; }
      for (const el of content.children) {
        const height = __height(el);
        if (el === this || el.contains(this)) { return { top: top - __y, bottom: top + height - __y, height: height }; }
        top += height;
      }
      return { top: 0, bottom: 0, height: 0 };
    };
    Element.prototype.getClientRects = function () { return this.isConnected && !undisplayed(this) ? [this.getBoundingClientRect()] : []; };
    Element.prototype.scrollIntoView = function () { window.scrollTo(0, window.__y + this.getBoundingClientRect().top); };
    Object.defineProperty(HTMLElement.prototype, 'offsetTop', { configurable: true, get() { return undisplayed(this) ? 0 : this.getBoundingClientRect().top + window.__y; } });
    Object.defineProperty(HTMLElement.prototype, 'offsetHeight', { configurable: true, get() { return this.getBoundingClientRect().height; } });
  `);
}
const top = (w, selector) => w.eval(`document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect().top`);
const paragraphs = n => Array.from({ length: n }, (_, i) => `p${i}`).join('\n\n');
const fence = src => '```mermaid\n' + src + '\n```\n';

module.exports = {
  path, assert, WEB_DIR, settle, waitFor, SHIKI_LOAD, quietPeriod, settlesAt, failureOf, freshPage, render, rendersInLinearTime, slugReference, test, fakeLayout, top, paragraphs, fence,
  results: () => ({ pass, fail }),
};
