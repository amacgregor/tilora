/**
 * Shared constants
 */

export const APP_NAME = 'Tilora';

export const DEFAULT_PREFERENCES = {
  modifierKey: 'ctrl' as const,
  theme: 'dark' as const,
  defaultUrl: 'https://www.google.com',
  minTileWidth: 200,
  minTileHeight: 150,
};

export const WINDOW_CONFIG = {
  minWidth: 800,
  minHeight: 600,
  defaultWidth: 1280,
  defaultHeight: 800,
  toolbarHeight: 38, // Shared by the toolbar CSS and native tile bounds
};

export const LAYOUT_CONFIG = {
  tileInset: 1,
  borderWidth: 1,
  focusBorderWidth: 2,
  resizeHandleSize: 8,
  defaultSplitRatio: 0.5,
};

export const TILE_LIFECYCLE = {
  // Minimum dimensions before a tile is considered too small and put to sleep
  sleepThresholdWidth: 200,
  sleepThresholdHeight: 150,
  // Time in ms of inactivity before sleeping unfocused tiles (0 = disabled)
  sleepAfterInactiveMs: 0,
  // Snapshot quality (0-100)
  snapshotQuality: 80,
  // Maximum width retained for a sleeping tile screenshot
  snapshotMaxWidth: 512,
};

export const COLORS = {
  border: '#3a3a3a',
  focusBorder: '#0078d4',
  background: '#1e1e1e',
  surface: '#252526',
  text: '#cccccc',
  textMuted: '#808080',
};
