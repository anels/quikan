import { $ } from './dom';
import { redraw } from './documents';
import { codeFallback, fontStack, sansFallback } from './fonts';
import { t } from './i18n';
import { editor, preview } from './panes';
import { currentTheme, settings, setWindowTheme } from './settings';

// Each apply* updates the shell and sends the setting to the preview. The
// show* parts are the shell's half alone, for start-up: the preview's 'ready'
// handler sends every setting once the frame can take it.

/** The shell's half of the theme: page colors and the editor. */
export function showTheme() {
  const { dark, background } = currentTheme();
  document.documentElement.dataset.dark = String(dark);
  document.documentElement.style.setProperty('--page', background);
  editor.setDark(dark);
}

export function applyTheme() {
  showTheme();
  const { id, dark } = currentTheme();
  preview.call('setTheme', id, dark);
  // Diagrams are drawn in the theme's light or dark palette, so draw again.
  redraw();
}

export function chooseTheme(id: string | null) {
  setWindowTheme(id);
  applyTheme();
}

/** The shell's half of the font size: CSS variables and the size label. */
export function showFontSize() {
  const size = settings.fontSize;
  document.documentElement.style.setProperty('--font-size', `${size}px`);
  // The sidebar follows the preview, scaled from the 16 pt default, with a
  // floor and ceiling so rows stay readable (SidebarTypography on macOS).
  const scaled = Math.min(Math.max(13 * Math.min(Math.max(size, 10), 32) / 16, 9), 28);
  document.documentElement.style.setProperty('--toc-font', `${scaled}px`);
  $('fontSizeValue').textContent = String(size);
}

export function applyFontSize() {
  showFontSize();
  preview.call('setFontSize', settings.fontSize);
}

/** The CSS font stacks for the chosen fonts; headings follow the body by default. */
export function currentFontStacks() {
  return {
    body: fontStack(settings.bodyFont, sansFallback),
    heading: fontStack(settings.headingFont || settings.bodyFont, sansFallback),
    code: fontStack(settings.codeFont, codeFallback),
  };
}

export function applyFonts() {
  preview.call('setFonts', currentFontStacks());
}

/** The reading column's width; null lets it use the whole window. */
export function applyPageWidth() {
  preview.call('setPageWidth', settings.pageWidthUnlimited ? null : settings.pageWidth);
}

export function applyReadingStyle() {
  const { readingLineHeight: lineHeight, paragraphSpacing, wrapCodeBlocks } = settings;
  preview.call('setReadingStyle', { lineHeight, paragraphSpacing, wrapCodeBlocks });
}

export function applyEditorStyle() {
  const { editorFont, editorFontSize, editorWordWrap } = settings;
  $('editor').style.setProperty('--editor-font', fontStack(editorFont, "Consolas, 'Cascadia Mono', 'Microsoft YaHei UI', monospace"));
  $('editor').style.setProperty('--editor-size', editorFontSize ? editorFontSize + 'px' : '');
  editor.setWordWrap(editorWordWrap);
}

export function applyMathOptions() {
  preview.call('setMathOptions', { bracketDelimiters: settings.mathBrackets });
}

export function applyFrontMatter() {
  preview.call('setFrontMatterShown', settings.frontMatter);
}

export function applyRendererLanguage() {
  preview.call('setUILanguage', {
    mermaidError: t('rendererMermaidError'),
    copy: t('rendererCopy'),
    copied: t('rendererCopied'),
    copyCode: t('rendererCopyCode'),
    foldSection: t('rendererFoldSection'),
    unfoldSection: t('rendererUnfoldSection'),
    changedBlock: t('rendererChangedBlock'),
    removedText: t('rendererRemovedText'),
    footnotes: t('rendererFootnotes'),
    backToReference: t('rendererBackToReference'),
    close: t('rendererClose'),
    note: t('rendererNote'),
    tip: t('rendererTip'),
    important: t('rendererImportant'),
    warning: t('rendererWarning'),
    caution: t('rendererCaution'),
  });
}

export function zoom(delta: number) {
  settings.fontSize = delta === 0 ? 16 : settings.fontSize + delta;
  applyFontSize();
}
