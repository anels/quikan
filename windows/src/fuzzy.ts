/** Lower case for comparing, with each accent joined to its letter: a name from a Mac can
 * store them apart. `toLowerCase` picks one of two small sigmas by what
 * follows, so a word would not be found inside a longer one. */
export const foldCase = (text: string) => text.normalize('NFC').toLowerCase().replaceAll('ς', 'σ');

// Subsequence match: "tfz" finds "Toggle Font Zoom". Open Quickly on the Mac
// does the same (FolderIndex.ranked), its command palette looks for the query as typed.
export function fuzzy(text: string, query: string): boolean {
  let at = 0;
  for (const char of query) {
    at = text.indexOf(char, at);
    if (at === -1) return false;
    at += 1;
  }
  return true;
}
