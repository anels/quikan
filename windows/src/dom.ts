// Looks an element up by id. The page is static, so a missing id is a bug in
// index.html, not a case to handle.
export const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

/** A new element with the given properties set. */
export const el = <K extends keyof HTMLElementTagNameMap>(tag: K, props: Partial<HTMLElementTagNameMap[K]> = {}) =>
  Object.assign(document.createElement(tag), props);
