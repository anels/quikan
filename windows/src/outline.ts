import type { Heading } from './bridge';
import { $ } from './dom';
import { connectSections, findInDocument, forgetMatch } from './findbar';
import { t } from './i18n';
import { showPreview } from './layout';
import { settings } from './settings';
import { updateSidebar } from './sidebar';
import { preview } from './panes';
import { buildTocTree, filterHeadings, flattenToc, type TocNode } from './toc';
import { replaceRows, treeRow } from './treerow';

let headings: Heading[] = [];
let outline: Heading[] = [];
let currentAnchor = '';
/** The section of the find bar's match, which goes before the section being read. */
let searchAnchor = '';
const titles = new Map<string, HTMLButtonElement>();

function markCurrent(change: () => void) {
  titles.get(searchAnchor || currentAnchor)?.removeAttribute('aria-current');
  change();
  titles.get(searchAnchor || currentAnchor)?.setAttribute('aria-current', 'location');
}

export const showCurrentHeading = (anchor: string) => markCurrent(() => { currentAnchor = anchor; });
connectSections((anchor) => {
  const title = headings.find((heading) => heading.anchor === anchor)?.title;
  markCurrent(() => { searchAnchor = title === undefined ? '' : anchor; });
  return title;
});

const tocCollapsed = new Set<string>();
/** What is folded in a filtered outline, which starts open so that every match shows. */
const filteredCollapsed = new Set<string>();
const tocFilter = $<HTMLInputElement>('tocFilter');
const collapsed = () => (tocFilter.value.trim() ? filteredCollapsed : tocCollapsed);

/** For another document: nothing listed, and no filter from the last one. */
export function clearHeadings() {
  tocFilter.value = '';
  showHeadings([]);
  forgetMatch();
}

export function showHeadings(next: Heading[]) {
  headings = next;
  currentAnchor = '';
  const anchors = new Set(headings.map((heading) => heading.anchor));
  for (const anchor of [...tocCollapsed]) if (!anchors.has(anchor)) tocCollapsed.delete(anchor);
  applyOutlineLevel();
}

export function applyOutlineLevel() {
  const level = settings.outlineMaxLevel;
  outline = headings.filter((heading) => heading.level <= level);
  updateSidebar(headings.length > 0);
  tocFilter.hidden = headings.length === 0;
  renderToc();
}

function renderToc() {
  titles.clear();
  // The depth preference limits browsing, never a search for a specific heading.
  const searching = !!tocFilter.value.trim();
  const listed = searching ? filterHeadings(headings, tocFilter.value) : outline;
  const tree = buildTocTree(listed);
  $('tocEmpty').hidden = listed.length > 0;
  $('tocEmpty').textContent = t(searching && headings.length > 0 ? 'searchEmpty' : 'noHeadings');
  $('tocFind').hidden = listed.length > 0 || !searching || headings.length === 0;
  replaceRows($('toc'), flattenToc(tree, collapsed()).map(tocRow));
}

function jumpTo(anchor: string) {
  showPreview();
  preview.call('scrollToAnchor', anchor, true);
}

/** Goes to the document's nth heading, from 1, while the outline is on screen. Returns whether it did. */
export function jumpToHeading(nth: number): boolean {
  const heading = outline[nth - 1];
  if (!heading || $('outlinePane').hidden || document.body.classList.contains('no-sidebar')) return false;
  jumpTo(heading.anchor);
  return true;
}

function tocRow(node: TocNode): HTMLElement {
  const { anchor, title } = node.heading;
  const fold = {
    expanded: !collapsed().has(anchor),
    onToggle: () => {
      if (!collapsed().delete(anchor)) collapsed().add(anchor);
      renderToc();
    },
  };
  const { row, title: button } = treeRow({
    key: anchor,
    depth: node.depth,
    title,
    tooltip: title,
    fold: node.children.length > 0 ? fold : undefined,
    onClick: () => jumpTo(anchor),
  });
  titles.set(anchor, button);
  if (anchor === (searchAnchor || currentAnchor)) button.setAttribute('aria-current', 'location');
  return row;
}

$('tocFind').onclick = () => {
  const query = tocFilter.value.trim();
  tocFilter.value = '';
  renderToc();
  showPreview();
  findInDocument(query);
};

tocFilter.addEventListener('input', () => {
  filteredCollapsed.clear();
  renderToc();
});
