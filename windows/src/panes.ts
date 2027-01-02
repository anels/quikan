// main.ts connects the handlers, so this file imports nothing that depends on
// the editor or the preview.
import { Preview, type PreviewMessage } from './bridge';
import { $ } from './dom';
import { Editor } from './editor';
import { settings } from './settings';

interface PaneHandlers {
  onEdit: () => void;
  onPreviewMessage: (message: PreviewMessage) => void;
}

let handlers: PaneHandlers | null = null;

export function connectPanes(next: PaneHandlers) {
  handlers = next;
}

export const frame = $<HTMLIFrameElement>('preview');
export const preview = new Preview(frame, (message) => handlers?.onPreviewMessage(message));
export const editor = new Editor($('editor'), () => handlers?.onEdit(), (line, fraction) => {
  if (settings.syncScrolling) preview.call('syncFromEditor', line, fraction);
});
