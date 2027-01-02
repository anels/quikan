import { $ } from './dom';
import { applyFonts, applyFontSize, applyFrontMatter, applyMathOptions, applyPageWidth, applyReadingStyle, applyRendererLanguage, applyTheme } from './appearance';
import { report, showBanner } from './banner';
import type { PreviewMessage } from './bridge';
import { changesSeen, sendChanges } from './changes';
import { finishPreviewNavigation, open, restorePlace, showPreviewStopped } from './documents';
import { previewMatchesChanged, refreshSearchLayout } from './findbar';
import { t } from './i18n';
import { invoke } from './ipc';
import { applyScrollSync, isSplitView, tellInSight } from './layout';
import { documentHTMLReceived, previewInterruptedExport } from './output';
import { showCurrentHeading, showHeadings } from './outline';
import { editor, preview } from './panes';
import { readingPositionFor, saveReadingPosition, withReadingPositions } from './readingposition';
import { advancePreviewGeneration, documentRevision, getDoc, readingHash } from './session';
import { settings } from './settings';
import { handleKey } from './shortcuts';
import { placeCaptured, recordJump } from './visits';

/** The address without its percent codes, unless what they stand for could disguise it. */
function readable(href: string): string {
  try {
    const text = decodeURI(href);
    return /[\p{C}\p{Zl}\p{Zp}]/u.test(text) ? href : text;
  } catch {
    return href;
  }
}

export function onPreviewMessage(message: PreviewMessage) {
  switch (message.name) {
    case 'ready': {
      // Also covers the frame loading again: give it everything back.
      // The base URL goes first: applying the theme draws the document.
      const doc = getDoc();
      if (doc) preview.call('setBaseURL', doc.baseUrl);
      if (settings.readingGeneration) preview.call('cancelReadingSave', settings.readingGeneration);
      applyFontSize();
      applyFonts();
      applyPageWidth();
      applyReadingStyle();
      applyMathOptions();
      applyFrontMatter();
      applyScrollSync();
      tellInSight();
      applyRendererLanguage();
      applyTheme();
      sendChanges();
      refreshSearchLayout();
      break;
    }
    case 'currentHeadingChanged':
      showCurrentHeading(message.text);
      break;
    case 'headingsExtracted':
      showHeadings(message.headings);
      break;
    case 'renderComplete':
      finishPreviewNavigation(message.revision);
      break;
    case 'renderFailed':
      showBanner(`${t('renderFailed')} ${message.text}`, [['cancel', () => {}]]);
      break;
    case 'linkHovered':
      $('hovered').textContent = readable(message.text);
      break;
    case 'linkClicked':
      void follow(message.text);
      break;
    case 'documentHTML':
      documentHTMLReceived(message.id, message.revision, message.html);
      break;
    case 'searchResultsChanged':
      previewMatchesChanged(message.current, message.total, message.heading);
      break;
    case 'scrollSync':
      if (isSplitView() && settings.syncScrolling) editor.scrollToLine(message.line);
      break;
    case 'taskToggled':
      if (isSplitView()) editor.setTask(message.line, message.text, message.checked);
      break;
    case 'readingPositionSaved': {
      const doc = getDoc();
      if (!settings.rememberReadingPosition || !doc?.path || message.base !== doc.baseUrl) break;
      const original = doc.path;
      const path = doc.readingPath ?? original;
      const hash = readingHash(editor.text);
      const current = message.revision === documentRevision();
      void withReadingPositions(() => {
        if (!settings.rememberReadingPosition || (message.generation ?? '') !== settings.readingGeneration) return;
        if (current) {
          saveReadingPosition(path, hash, message, original);
        } else if (!readingPositionFor(doc, hash)) {
          // The empty hash never trusts an old index. A unique block or the ratio can still work.
          saveReadingPosition(path, '', message, original);
        }
      }).catch(console.warn);
      break;
    }
    case 'jumped':
      if (message.base === getDoc()?.baseUrl) {
        recordJump({ anchors: message.revision === documentRevision() ? message.anchors : [], ratio: message.ratio });
      }
      break;
    case 'changesSeen':
      changesSeen(message.id);
      break;
    case 'placeCaptured':
      placeCaptured(message.id, message);
      break;
    case 'key':
      // The frame already kept the key from its own page.
      handleKey(message);
      break;
  }
}

export function previewCrashed() {
  advancePreviewGeneration();
  previewInterruptedExport();
  restorePlace();
  if (!preview.crashed()) showPreviewStopped();
}

async function follow(href: string) {
  const link = await invoke('follow_link', { href });
  if (link.kind === 'open') await open('open_pending');
  else if (link.kind === 'here') {
    if (link.anchor) preview.call('scrollToAnchor', link.anchor, true);
    else preview.call('toTop');
  } else if (link.kind === 'missing') report('target_missing');
}
