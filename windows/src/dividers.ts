// The two dividers the reader can drag: beside the sidebar, and between the editor and the preview.
import { $ } from './dom';
import { settings } from './settings';

type Divider = {
  id: string;
  key: 'sidebarWidth' | 'editorShare';
  min: number;
  max: number;
  step: number;
  /** The size that puts the divider at `x`. */
  at: (x: number) => number;
  apply: (value: number) => void;
  /** What the window has room for, where that is less than `max`. */
  room?: () => number;
};

const root = () => document.documentElement.style;

const dividers: Divider[] = [
  {
    // The widths of the Mac's sidebar.
    id: 'sidebarDivider', key: 'sidebarWidth', min: 180, max: 400, step: 10,
    at: (x) => x - $('sidebar').getBoundingClientRect().left,
    apply: (value) => root().setProperty('--sidebar-width', `${value}px`),
    // As in style.css.
    room: () => window.innerWidth / 2,
  },
  {
    // The editor's percent of the document area.
    id: 'editorDivider', key: 'editorShare', min: 20, max: 80, step: 2,
    at: (x) => {
      const area = $('documentArea').getBoundingClientRect();
      return ((x - area.left) / area.width) * 100;
    },
    apply: (value) => root().setProperty('--editor-share', String(value)),
  },
];

for (const { id, key, min, max, step, at, apply, room } of dividers) {
  const divider = $(id);
  let value = 0;
  const set = (next: number) => {
    value = Math.round(Math.min(max, Math.max(min, next)));
    apply(value);
    divider.setAttribute('aria-valuenow', String(value));
  };
  divider.setAttribute('aria-valuemin', String(min));
  divider.setAttribute('aria-valuemax', String(max));
  set(settings[key]);

  let dragging = false;
  divider.addEventListener('pointerdown', (event) => {
    if (event.button !== 0) return;
    // Keeps the text from being selected, and the focus where it is: the reader goes on typing.
    event.preventDefault();
    // The moves keep coming while the pointer is over the preview.
    divider.setPointerCapture(event.pointerId);
    dragging = true;
    document.body.classList.add('resizing');
  });
  divider.addEventListener('pointermove', (event) => {
    if (dragging) set(at(event.clientX));
  });
  const end = () => {
    if (!dragging) return;
    dragging = false;
    document.body.classList.remove('resizing');
    settings[key] = value;
  };
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) divider.addEventListener(type, end);
  divider.addEventListener('keydown', (event) => {
    // Alt+Left and Alt+Right are Back and Forward.
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    // From the size on screen, or the first presses would change nothing there.
    const most = Math.min(max, room?.() ?? max);
    const from = Math.min(value, most);
    const next = { ArrowLeft: from - step, ArrowRight: from + step, Home: min, End: most }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    set(next);
    settings[key] = value;
  });
}
