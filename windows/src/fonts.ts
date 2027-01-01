export const sansFallback = "'Segoe UI', 'Microsoft YaHei UI', 'Yu Gothic UI', 'Meiryo', sans-serif";
export const codeFallback = "Consolas, 'Cascadia Mono', monospace";

/** A CSS font stack from an optional family name. Quotes, backslashes and line breaks are
 * dropped: inside a quoted family they could end the string early. */
export function fontStack(name: string, fallback: string): string {
  const clean = name.replace(/["\\<>\n\r]/g, '').trim();
  return clean ? `"${clean}", ${fallback}` : fallback;
}
