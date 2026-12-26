import { app, nativeTheme, systemPreferences } from 'electron';
import { existsSync, readFileSync, unwatchFile, watchFile } from 'node:fs';
import { join } from 'node:path';

export function palettePaneColor(source: string): string | undefined {
  let colors = false;
  let accent: string | undefined;
  let pane: string | undefined;
  for (const raw of source.split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith('[')) colors = line === '[colors]';
    if (!colors) continue;
    const entry = /^(accent|pane-focus)\s*=\s*(#[0-9a-f]{6}|none)\s*(?:;.*)?$/i.exec(line);
    if (!entry) continue;
    const value = entry[2]!.toLowerCase();
    if (entry[1]!.toLowerCase() === 'pane-focus') pane = value === 'none' ? 'transparent' : value;
    else if (value !== 'none') accent = value;
  }
  return pane ?? accent;
}

export function watchPaneColor(onChange: (color: string) => void): void {
  const file = process.env.TILORA_THEME_FILE || (process.platform === 'linux'
    ? join(process.env.XDG_CONFIG_HOME || join(app.getPath('home'), '.config'), 'theme', 'colors.ini') : undefined);
  let palette: string | undefined;
  let current: string | undefined;
  const update = (): void => {
    let color = palette;
    if (!color) {
      const accent = systemPreferences.getAccentColor?.();
      color = accent && /^[0-9a-f]{8}$/i.test(accent) ? '#' + accent : 'Highlight';
    }
    if (current !== color) { current = color; onChange(color); }
  };
  const reload = (): void => {
    if (file) {
      try { palette = palettePaneColor(readFileSync(file, 'utf8')); }
      catch { palette = undefined; }
    }
    update();
  };
  // Follow generated files across rename, deletion and explicitly configured late creation, including symlinks.
  if (file && (process.env.TILORA_THEME_FILE || existsSync(file))) watchFile(file, { persistent: false, interval: 1000 }, reload);
  nativeTheme.on('updated', update);
  systemPreferences.on('accent-color-changed', update);
  reload();
  app.once('quit', () => {
    if (file) unwatchFile(file, reload);
    nativeTheme.off('updated', update);
    systemPreferences.off('accent-color-changed', update);
  });
}
