// The sidebar's table of contents, mirroring TableOfContentsView.swift:
// a case-insensitive filter, then a tree where a heading nests under the
// nearest preceding heading of a smaller level.
import type { Heading } from './bridge';
import { foldCase } from './fuzzy';

export interface TocNode {
  heading: Heading;
  depth: number;
  children: TocNode[];
}

/** The matching headings and the ones above them, which tell two of the same name apart. */
export function filterHeadings(headings: Heading[], query: string): Heading[] {
  const needle = foldCase(query.trim());
  if (!needle) return headings;
  const kept = new Set<Heading>();
  const path: Heading[] = [];
  for (const heading of headings) {
    while (path.length > 0 && path[path.length - 1].level >= heading.level) path.pop();
    path.push(heading);
    if (foldCase(heading.title).includes(needle)) for (const above of path) kept.add(above);
  }
  return headings.filter((heading) => kept.has(heading));
}

/** H2 under H1, H3 under H2, and an H1→H3 jump still nests. */
export function buildTocTree(headings: Heading[]): TocNode[] {
  const roots: TocNode[] = [];
  const stack: TocNode[] = [];
  for (const heading of headings) {
    while (stack.length > 0 && stack[stack.length - 1].heading.level >= heading.level) {
      stack.pop();
    }
    const parent = stack[stack.length - 1];
    const node: TocNode = { heading, depth: parent ? parent.depth + 1 : 0, children: [] };
    (parent ? parent.children : roots).push(node);
    stack.push(node);
  }
  return roots;
}

/** Nodes in display order, skipping the children of collapsed ones. */
export function flattenToc(nodes: TocNode[], collapsed: ReadonlySet<string>): TocNode[] {
  const out: TocNode[] = [];
  const walk = (list: TocNode[]) => {
    for (const node of list) {
      out.push(node);
      if (!collapsed.has(node.heading.anchor)) walk(node.children);
    }
  };
  walk(nodes);
  return out;
}
