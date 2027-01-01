import { describe, expect, it } from 'vitest';

import type { Heading } from './bridge';
import { buildTocTree, filterHeadings, flattenToc } from './toc';

const heading = (level: number, title: string): Heading => ({ level, title, anchor: title.toLowerCase() });

describe('the table of contents', () => {
  it('filters by title, ignoring case and surrounding spaces', () => {
    const all = [heading(1, 'Intro'), heading(2, 'Install'), heading(2, 'Usage')];
    expect(filterHeadings(all, ' INST ').map((h) => h.title)).toEqual(['Intro', 'Install']);
    expect(filterHeadings(all, '   ')).toBe(all);
  });

  it('filters a Greek title whatever sigma ends the query', () => {
    const all = [heading(1, 'ΟΔΟΣΑ'), heading(2, 'ΟΔΟΣ'), heading(2, 'οδος')];
    for (const query of ['ΟΔΟΣ', 'οδος', 'οδοσ']) expect(filterHeadings(all, query)).toEqual(all);
  });

  it('nests a heading under the nearest smaller one, even across a level jump', () => {
    const tree = buildTocTree([heading(1, 'A'), heading(2, 'B'), heading(3, 'C'), heading(1, 'D'), heading(3, 'E')]);
    expect(tree.map((node) => node.heading.title)).toEqual(['A', 'D']);
    expect(tree[0].children.map((node) => node.heading.title)).toEqual(['B']);
    expect(tree[0].children[0].children.map((node) => node.heading.title)).toEqual(['C']);
    // D is an H1, E an H3: E nests under D rather than becoming a root.
    expect(tree[1].children.map((node) => node.heading.title)).toEqual(['E']);
    expect(tree[1].children[0].depth).toBe(1);
  });

  it('drops the children of a collapsed heading from the displayed order', () => {
    const tree = buildTocTree([heading(1, 'A'), heading(2, 'B'), heading(2, 'C')]);
    expect(flattenToc(tree, new Set()).map((node) => node.heading.title)).toEqual(['A', 'B', 'C']);
    expect(flattenToc(tree, new Set(['a'])).map((node) => node.heading.title)).toEqual(['A']);
  });
});
