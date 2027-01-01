/* global document, innerHeight */
// Run with Google Chrome installed. The demo uses an H.264 video.
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';

const browser = await chromium.launch({ channel: 'chrome' });
try {
  const page = await browser.newPage({ viewport: { width: 320, height: 800 } });
  page.setDefaultTimeout(10_000);
  await page.goto(new URL('../docs/index.html', import.meta.url).href);
  assert.equal(await page.locator('html').evaluate(html => html.scrollWidth), 320,
    'the demo should fit a narrow screen');

  const shot = page.locator('.hero .shot');
  const themes = page.getByRole('group', { name: 'Screenshot theme' });
  for (const [name, file] of [['Nord', 'screenshot-nord.png'], ['GitHub Light', 'screenshot.png']]) {
    await themes.getByRole('button', { name, exact: true }).click();
    const selected = themes.getByRole('button', { pressed: true });
    assert.equal((await selected.textContent()).trim(), name);
    assert.equal(await shot.getAttribute('href'), file);
    const image = await shot.locator('img').evaluate(async img => {
      await img.decode();
      return { file: new URL(img.currentSrc).pathname.split('/').at(-1), width: img.naturalWidth };
    });
    assert.equal(image.file, file);
    assert.ok(image.width > 0, `${name} screenshot should load`);
  }

  const chapters = await page.locator('#demo button[data-start]').all();
  assert.ok(chapters.length > 1, 'the demo should have chapter controls');
  const video = page.locator('#demo video');
  // Seek backward so playback from a previous chapter can't reach the next timestamp on its own.
  for (const chapter of chapters.reverse()) {
    const label = (await chapter.innerText()).trim();
    const time = /^(\d+:[0-5]\d(?::[0-5]\d)?)(?:\s|$)/.exec(label);
    assert.ok(time, `chapter lacks a readable timestamp: ${label}`);
    const second = time[1].split(':').reduce((seconds, part) => seconds * 60 + Number(part), 0);
    assert.equal(await chapter.getAttribute('data-start'), String(second), label);

    // Start with the button at the bottom of the viewport and the video below it.
    await chapter.evaluate(button => button.scrollIntoView({ block: 'end', behavior: 'instant' }));
    assert.ok(await video.evaluate(video => video.getBoundingClientRect().top >= innerHeight),
      `video should start below the chapter: ${label}`);
    await chapter.click();
    await page.waitForFunction(second => {
      const video = document.querySelector('#demo video');
      return video && !video.paused && !video.seeking && video.readyState >= video.HAVE_CURRENT_DATA
        && video.currentTime >= second && video.currentTime < second + 2;
    }, second).catch(error => {
      throw new Error(`video did not start at ${label}`, { cause: error });
    });
    const visible = await video.evaluate(video => {
      video.pause();
      const { top, bottom } = video.getBoundingClientRect();
      return top < innerHeight && bottom > 0;
    });
    assert.ok(visible, `chapter should bring the video into view: ${label}`);
  }
  console.log('PASS demo screenshots, narrow layout and video chapters');
} finally {
  await browser.close();
}
