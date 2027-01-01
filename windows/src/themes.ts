// Mirrors MarkdownTheme.all in the macOS app. `id` names the theme's css file.
interface Theme { id: string; name: string; dark: boolean; background: string }

const theme = (id: string, name: string, dark: boolean, background: string): Theme =>
  ({ id, name, dark, background });

export const themes: Theme[] = [
  theme('github-light', 'GitHub Light', false, '#ffffff'),
  theme('github-dark', 'GitHub Dark', true, '#0d1117'),
  theme('solarized-light', 'Solarized Light', false, '#fdf6e3'),
  theme('solarized-dark', 'Solarized Dark', true, '#002b36'),
  theme('dracula', 'Dracula', true, '#282a36'),
  theme('nord', 'Nord', true, '#2e3440'),
  theme('one-light', 'One Light', false, '#fafafa'),
  theme('one-dark', 'One Dark', true, '#282c34'),
  theme('catppuccin-latte', 'Catppuccin Latte', false, '#eff1f5'),
  theme('catppuccin-mocha', 'Catppuccin Mocha', true, '#1e1e2e'),
  theme('gruvbox-light', 'Gruvbox Light', false, '#fbf1c7'),
  theme('gruvbox-dark', 'Gruvbox Dark', true, '#282828'),
  theme('tokyo-night', 'Tokyo Night', true, '#1a1b26'),
  theme('rose-pine', 'Rosé Pine', true, '#191724'),
  theme('monokai', 'Monokai', true, '#272822'),
  theme('ayu-dark', 'Ayu Dark', true, '#0b0e14'),
];
