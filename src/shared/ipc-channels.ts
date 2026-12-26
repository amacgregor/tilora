/**
 * IPC channel definitions for main <-> renderer communication
 */

export const IPC_CHANNELS = {
  // Workspace
  TILE_MENU_STATE: 'app:tile-menu-state',
  APP_SHOW_MENU: 'app:show-menu',
  WORKSPACE_SHOW_MENU: 'workspace:show-menu',

  // Window
  PANE_FOCUS_COLOR: 'pane:focus-color',

  // Tile Views (WebContentsView-based) - Renderer -> Main
  TILE_VIEW_CREATE: 'tile-view:create',
  TILE_VIEW_DESTROY: 'tile-view:destroy',
  TILE_VIEW_SET_BOUNDS: 'tile-view:set-bounds',
  TILE_VIEW_NAVIGATE: 'tile-view:navigate',
  TILE_VIEW_GO_BACK: 'tile-view:go-back',
  TILE_VIEW_GO_FORWARD: 'tile-view:go-forward',
  TILE_VIEW_RELOAD: 'tile-view:reload',
  TILE_VIEW_STOP: 'tile-view:stop',
  TILE_VIEW_SET_MUTED: 'tile-view:set-muted',
  TILE_VIEW_FOCUS: 'tile-view:focus',
  TILE_VIEW_CAPTURE: 'tile-view:capture',

  // Tile Views - Main -> Renderer (Events)
  TILE_VIEW_CREATED: 'tile-view:created',
  TILE_VIEW_NAVIGATION_STATE: 'tile-view:navigation-state',
  TILE_VIEW_TITLE_UPDATED: 'tile-view:title-updated',
  TILE_VIEW_AUDIO_STATE: 'tile-view:audio-state',
  TILE_VIEW_LOAD_ERROR: 'tile-view:load-error',
  TILE_CONTEXT_COMMAND: 'tile-view:context-command',
  YOUTUBE_SHORTS_AUTO_SCROLL: 'youtube-shorts:auto-scroll',
  TILE_MEDIA_PLAYBACK: 'tile-view:media-playback',
  TILE_VIEW_FOCUSED: 'tile-view:focused',
  TILE_VIEW_FULLSCREEN: 'tile-view:fullscreen',
  TILE_VIEW_FAVICON: 'tile-view:favicon',

  // Profile management
  PROFILE_LIST: 'profile:list',
  PROFILE_GET: 'profile:get',
  PROFILE_GET_DEFAULT: 'profile:get-default',
  PROFILE_CREATE: 'profile:create',
  PROFILE_UPDATE: 'profile:update',
  PROFILE_DELETE: 'profile:delete',
  PROFILE_SET_DEFAULT: 'profile:set-default',

  // Profile selector dialog
  PROFILE_SELECTOR_RESULT: 'profile:selector-result',
  PROFILE_SELECTOR_RESIZE: 'profile:selector-resize',

  // Get current window's profile
  GET_WINDOW_PROFILE: 'get-window-profile',
} as const;

export type IpcChannel = (typeof IPC_CHANNELS)[keyof typeof IPC_CHANNELS];
