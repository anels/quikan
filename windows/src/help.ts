// The help pages are the Mac's, shared in the renderer folder. A passage that is
// worded for the Mac is written "<mac>Mac</mac><!--win:Windows-->": the Mac draws
// it as it stands, since neither mark shows, and this app takes the second half.
import english from '../../shared/Web/help/help.en.md?raw';
import chinese from '../../shared/Web/help/help.zh.md?raw';
import { readsChinese } from './i18n';

export const forWindows = (text: string) => text
  // A checkout may give the files Windows line ends, which the editor does not keep.
  .replace(/\r\n?/g, '\n')
  .replace(/<mac>[\s\S]*?<\/mac><!--win:([\s\S]*?)-->/g, '$1');

/** The page in the app's language, as the Mac chooses it: Chinese or English. */
export const helpText = () => forWindows(readsChinese ? chinese : english);
