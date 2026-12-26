import { prefersH264, setH264 } from './site-permissions';
import { sendShortsPreference } from './youtube-shorts';
import { isShortsPath, isYouTubeDesktop } from '@shared/youtube-shorts';
import { KEEPER_ID } from './crx-downloader';
import { profileManager } from './profile-manager';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { app, BrowserWindow, dialog, Menu, type MenuItemConstructorOptions } from 'electron';
import { MENU_DIRECTIONS, type TileMenuState } from '@shared/workspace';
import { IPC_CHANNELS } from '@shared/ipc-channels';
import { windowManager, type WindowContext } from './window-manager';
import { extensionManager } from './extension-manager';
import { showProfileSelector } from './profile-selector';
import { tileViewManager } from './tile-view-manager';
import { showTileContextMenu } from './tile-context-menu';
import { handleUI } from './trusted-ui';

type Item = MenuItemConstructorOptions;
const separator: Item = { type: 'separator' };
const emptyState: TileMenuState = {
  hasTile: false, multipleTiles: false, zoomed: false, canReopen: false, muted: false, loading: false,
  canGoBack: false, canGoForward: false, neighbors: [], resizeDirections: [],
};
const states = new WeakMap<BrowserWindow, TileMenuState>();
const directionKeys = { left: 'H', down: 'J', up: 'K', right: 'L' };
let applicationMenu: Menu;
let structureKey = '';
let appliedState: TileMenuState | undefined;

function menuAction(action: () => Promise<void>): () => void {
  return () => { void action().catch(error => console.error('Menu action failed', error)); };
}

function shortsMenuItem(context: WindowContext): Item {
  const profileId = context.profileId;
  return { label: 'Auto-scroll YouTube Shorts', type: 'checkbox',
    checked: profileManager.getProfile(profileId)?.shortsAutoScroll === true,
    click: item => {
      profileManager.updateProfile(profileId, { shortsAutoScroll: item.checked });
      for (const owner of windowManager.getAllWindows()) {
        if (owner.profileId !== profileId) continue;
        for (const tile of tileViewManager.getViewsForWindow(owner.id)) sendShortsPreference(tile.view.webContents, profileId);
      }
      refreshApplicationMenu();
    } };
}

function extensionItems(context: WindowContext): Item[] {
  const win = context.window;
  const profile = profileManager.getProfile(context.profileId)?.name ?? context.profileId;
  const entries = extensionManager.list(context);
  const busy = extensionManager.isBusy(context);
  const hasKeeper = entries.some(entry => entry.id === KEEPER_ID);
  function action(label: string, run: () => void | Promise<void>): Item {
    return { label, enabled: !busy, click: menuAction(async () => {
      try { await run(); } catch (error) {
        if (!win.isDestroyed()) await dialog.showMessageBox(win, { type: 'error', message: label,
          detail: error instanceof Error ? error.message : 'Extension operation failed' });
      }
    }) };
  }
  async function confirm(message: string, detail: string, button: string): Promise<boolean> {
    return (await dialog.showMessageBox(win, { type: 'question', message, detail,
      buttons: ['Cancel', button], defaultId: 0, cancelId: 0 })).response === 1;
  }
  async function install(folder?: string): Promise<void> {
    const currentVersion = folder ? undefined : extensionManager.loaded(context, KEEPER_ID)?.version;
    const ext = await extensionManager.install(context, folder);
    if (!win.isDestroyed()) await dialog.showMessageBox(win, { type: 'info', message: currentVersion === ext.version ? 'Keeper is up to date' : ext.name + ' ' + ext.version,
      detail: currentVersion === ext.version ? 'Version ' + ext.version + ' is installed in ' + profile + '.' :
        'Enabled in ' + profile + '. Reload already-open tiles to activate the extension on those pages.' });
  }
  const items: Item[] = [];
  for (const entry of entries) {
    const ext = extensionManager.loaded(context, entry.id);
    const name = entry.id === KEEPER_ID ? 'Keeper' : ext?.name ?? path.basename(entry.path);
    if (ext && extensionManager.launchPage(ext)) items.push(action('Open ' + name, () => { extensionManager.open(context, ext); }));
    if (entry.id === KEEPER_ID) items.push(action('Check for Keeper Update…', () => install()));
    items.push(action('Remove ' + name + '…', async () => {
      if (await confirm('Remove ' + name + ' from ' + profile + '?', 'This removes the extension from this profile.', 'Remove')) {
        await extensionManager.remove(context, entry.id);
      }
    }), separator);
  }
  if (busy) items.push({ label: 'Updating extensions…', enabled: false });
  if (!hasKeeper) items.push(action('Install Keeper Password Manager…', async () => {
    if (await confirm('Install Keeper in ' + profile + '?',
      'Tilora downloads the signed Keeper extension from the Chrome Web Store. Keeper can read and change sites you visit, including sign-in forms.', 'Install')) await install();
  }));
  items.push(action('Load Unpacked Extension…', async () => {
    const chosen = await dialog.showOpenDialog(win, { title: 'Choose an extension folder', properties: ['openDirectory'] });
    const folder = chosen.filePaths[0];
    if (chosen.canceled || !folder) return;
    const manifest = JSON.parse(await fs.readFile(path.join(folder, 'manifest.json'), 'utf8')) as {
      permissions?: string[]; host_permissions?: string[]; content_scripts?: { matches?: string[] }[];
    };
    const permissions = [...new Set([...(manifest.permissions ?? []), ...(manifest.host_permissions ?? []),
      ...(manifest.content_scripts ?? []).flatMap(script => script.matches ?? [])])];
    const detail = [folder, 'Load only extensions you trust. The selected folder supplies the code each time Tilora starts.',
      'Requested access: ' + (permissions.join(', ') || 'None listed')].join('\n\n');
    if (await confirm('Load this extension in ' + profile + '?', detail, 'Load')) await install(folder);
  }));
  return items;
}

function command(context: WindowContext | null, label: string, id: string, accelerator: string): Item {
  return {
    label, id, accelerator,
    click: () => {
      if (context && !context.window.isDestroyed()) context.window.webContents.send(id);
    },
  };
}

function workspaceItems(context: WindowContext | null): Item[] {
  const items: Item[] = (context?.appState.workspaces ?? []).map((workspace, index) => {
    const name = typeof workspace.name === 'string' && workspace.name.trim() ? workspace.name : `Workspace ${index + 1}`;
    return {
      label: process.platform === 'darwin' ? name : name.replace(/&/g, '&&'),
      type: 'radio',
      checked: workspace.id === context?.appState.activeWorkspaceId,
      accelerator: index < 9 ? `CmdOrCtrl+${index + 1}` : undefined,
      click: () => context?.window.webContents.send('switch-workspace', index),
    };
  });
  if (items.length) items.push(separator);
  items.push({ id: 'rename-workspace', label: 'Rename Workspace…', enabled: !!context?.appState.workspaces.length,
    click: () => {
      if (!context || context.window.isDestroyed()) return;
      context.window.webContents.focus();
      context.window.webContents.send('rename-workspace');
    },
  });
  items.push({ ...command(context, 'New Workspace', 'new-workspace', 'CmdOrCtrl+T'), enabled: !!context });
  return items;
}

function tileActions(context: WindowContext | null, state: TileMenuState, fixed: boolean) {
  return {
    mute: { ...command(context, fixed ? 'Toggle Tile Mute' : state.muted ? 'Unmute This Tile' : 'Mute This Tile', 'toggle-mute', 'Alt+M'), enabled: state.hasTile },
    solo: { ...command(context, 'Unmute Only This Tile', 'mute-all-except-focused', 'Alt+Shift+M'), enabled: state.hasTile },
    zoom: { ...command(context, fixed ? 'Toggle Tile Zoom' : state.zoomed ? 'Restore Split' : 'Zoom Tile', 'toggle-tile-zoom', 'CmdOrCtrl+Shift+Enter'), enabled: state.multipleTiles },
    reopen: { ...command(context, 'Reopen Closed Tile', 'reopen-closed-tile', 'CmdOrCtrl+Shift+T'), enabled: state.canReopen },
    close: { ...command(context, 'Close Tile', 'close-tile', 'CmdOrCtrl+W'), enabled: state.multipleTiles },
  };
}

function menuTemplate(context: WindowContext | null, state: TileMenuState, surface: 'toolbar' | 'menubar'): Item[] {
  const window = context?.window;
  const { mute, solo, close, zoom, reopen } = tileActions(context, state, surface === 'menubar');
  const split = [
    command(context, 'Split Side by Side', 'split-vertical', 'CmdOrCtrl+D'),
    command(context, 'Split Top and Bottom', 'split-horizontal', 'CmdOrCtrl+Shift+D'),
  ];
  const audio = [mute, solo, command(context, 'Unmute All Tiles in Workspace', 'unmute-all', 'Alt+U')];
  const newWindow: Item = {
    label: 'New Window…', accelerator: 'CmdOrCtrl+N',
    click: menuAction(async () => {
      const profileId = await showProfileSelector(window ?? BrowserWindow.getFocusedWindow() ?? undefined);
      if (profileId) windowManager.createWindow(undefined, profileId);
    }),
  };
  const closeWindow: Item = {
    label: 'Close Window', accelerator: 'CmdOrCtrl+Shift+W', enabled: !!window, click: () => window?.close(),
  };
  const fullscreen: Item = { role: 'togglefullscreen' };
  const inspect: Item[] = app.isPackaged ? [] : [{
    label: 'Inspect Tilora Interface', accelerator: 'F12', enabled: !!window,
    click: () => window?.webContents.toggleDevTools(),
  }];
  const edit: Item = { label: 'Edit', submenu: [
    { role: 'undo' }, { role: 'redo' }, separator, { role: 'cut' },
    { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' },
  ] };
  const navigate: Item = { label: 'Navigate', submenu: [
    command(context, 'Back', 'go-back', 'Alt+Left'),
    command(context, 'Forward', 'go-forward', 'Alt+Right'),
    command(context, surface === 'menubar' ? 'Reload or Stop Tile' : state.loading ? 'Stop Loading' : 'Reload Tile', 'reload-tile', 'CmdOrCtrl+R'),
    separator,
    { label: 'Focus Address Bar', accelerator: 'CmdOrCtrl+L', enabled: !!window, click: () => {
      window?.webContents.focus();
      window?.webContents.send('focus-url-bar');
    } },
    ...(context ? [separator, shortsMenuItem(context)] : []),
    { label: 'Prefer H.264 on YouTube', type: 'checkbox', checked: prefersH264(),
      click: item => { setH264(item.checked); refreshApplicationMenu(); } },
  ] };
  const workspaces: Item = { label: 'Workspaces', submenu: workspaceItems(context) };
  const extensions: Item[] = context ? [{ label: 'Extensions', submenu: extensionItems(context) }] : [];
  const windowItems: Item[] = [{ role: 'minimize' }];
  if (process.platform === 'darwin') {
    windowItems.push({ role: 'zoom' }, separator, { role: 'front' });
  } else {
    windowItems.push({
      label: window?.isMaximized() ? 'Restore Window Size' : 'Maximize Window',
      enabled: !!window, click: () => {
        if (window?.isMaximized()) window.unmaximize();
        else window?.maximize();
      },
    });
  }

  const directionGroups = [
    { label: 'Focus', verb: 'Focus', action: 'focus', modifier: 'Alt', available: state.neighbors },
    { label: 'Swap', verb: 'Swap', action: 'swap', modifier: 'Ctrl+Alt', available: state.neighbors },
    { label: 'Resize', verb: 'Move Divider', action: 'resize', modifier: 'Ctrl+Shift', available: state.resizeDirections },
  ].map(group => {
    const directions = surface === 'toolbar' ? group.available : MENU_DIRECTIONS;
    const submenu = directions.map(direction => {
      const name = direction[0]!.toUpperCase() + direction.slice(1);
      const label = surface === 'toolbar' ? group.verb + ' ' + name : name;
      return command(context, label, group.action + '-' + direction, group.modifier + '+' + directionKeys[direction]);
    });
    return { label: group.label, submenu };
  });

  if (surface === 'toolbar') {
    const arrange: Item[] = [];
    for (const group of directionGroups) {
      if (!group.submenu.length) continue;
      if (arrange.length) arrange.push(separator);
      arrange.push(...group.submenu);
    }
    return [
      ...audio, separator,
      ...split, zoom, { label: 'Arrange Tiles', submenu: arrange, enabled: arrange.length > 0 }, close, reopen, separator,
      workspaces, navigate, edit, ...extensions,
      { label: 'Window', submenu: [
        newWindow, separator, fullscreen, ...windowItems, ...inspect, separator, closeWindow, { role: 'quit' },
      ] },
    ];
  }

  const file: Item[] = [newWindow, closeWindow];
  if (process.platform !== 'darwin') file.push(separator, { role: 'quit' });
  const template: Item[] = [
    { label: 'File', submenu: file }, edit, { label: 'View', submenu: [fullscreen, ...inspect] },
    { label: 'Tiles', submenu: [...split, zoom, close, reopen, separator, ...directionGroups] },
    navigate, workspaces, { label: 'Audio', submenu: audio }, ...extensions,
    { label: 'Window', submenu: windowItems },
  ];
  if (process.platform === 'darwin') template.unshift({ role: 'appMenu' });
  return template;
}

function applyAvailability(menu: Menu, state: TileMenuState): void {
  const enable = (id: string, value: boolean): void => {
    const item = menu.getMenuItemById(id);
    if (item && item.enabled !== value) item.enabled = value;
  };
  for (const id of ['split-vertical', 'split-horizontal', 'reload-tile', 'toggle-mute', 'mute-all-except-focused', 'unmute-all']) {
    enable(id, state.hasTile);
  }
  enable('toggle-tile-zoom', state.multipleTiles);
  enable('reopen-closed-tile', state.canReopen);
  enable('close-tile', state.multipleTiles);
  enable('go-back', state.canGoBack);
  enable('go-forward', state.canGoForward);
  for (const dir of MENU_DIRECTIONS) {
    enable('focus-' + dir, state.neighbors.includes(dir));
    enable('swap-' + dir, state.neighbors.includes(dir));
    enable('resize-' + dir, state.resizeDirections.includes(dir));
  }
}

export function refreshApplicationMenu(): void {
  const context = windowManager.getFocusedWindow();
  const state = context ? states.get(context.window) ?? emptyState : emptyState;
  const key = JSON.stringify([context?.id, context?.window.isMaximized(), context?.appState.activeWorkspaceId,
    context?.appState.workspaces.map(w => [w.id, w.name]), context && profileManager.getProfile(context.profileId)?.shortsAutoScroll === true, prefersH264()]);
  if (key !== structureKey) {
    applicationMenu = Menu.buildFromTemplate(menuTemplate(context, state, 'menubar'));
    applyAvailability(applicationMenu, state);
    Menu.setApplicationMenu(applicationMenu);
    structureKey = key;
  } else if (appliedState !== state) {
    applyAvailability(applicationMenu, state);
  }
  appliedState = state;
}

function popup(menu: Menu, window: BrowserWindow, x: number, y: number): Promise<void> {
  return new Promise(resolve => menu.popup({
    window, x: Number.isFinite(x) ? Math.max(0, Math.round(x)) : 0,
    y: Number.isFinite(y) ? Math.max(0, Math.round(y)) : 0, callback: resolve,
  }));
}

export function setupMenus(): void {
  extensionManager.setMenuRefresh(() => { structureKey = ''; refreshApplicationMenu(); });
  tileViewManager.setContextMenuHandler((window, view, id, params) => {
    const url = URL.parse(view.webContents.getURL());
    const owner = windowManager.getWindowByBrowserWindow(window);
    const shorts = owner && url && isYouTubeDesktop(url.origin) && isShortsPath(url.pathname) ? shortsMenuItem(owner) : undefined;
    showTileContextMenu(window, view, id, params, states.get(window) ?? emptyState, shorts);
  });
  refreshApplicationMenu();
  app.on('browser-window-focus', refreshApplicationMenu);
  app.on('window-all-closed', refreshApplicationMenu);
  app.on('browser-window-created', (_event, window) => {
    const refreshIfFocused = (): void => { if (window.isFocused()) refreshApplicationMenu(); };
    window.on('maximize', refreshIfFocused);
    window.on('unmaximize', refreshIfFocused);
  });
  handleUI(IPC_CHANNELS.TILE_MENU_STATE, (event, state: TileMenuState) => {
    const window = BrowserWindow.fromWebContents(event.sender);
    if (!window || !state || !Array.isArray(state.neighbors) || !Array.isArray(state.resizeDirections)) return;
    states.set(window, state);
    if (window.isFocused()) refreshApplicationMenu();
  });
  handleUI(IPC_CHANNELS.WORKSPACE_SHOW_MENU, async (event, x: number, y: number) => {
    const window = BrowserWindow.fromWebContents(event.sender);
    const context = window && windowManager.getWindowByBrowserWindow(window);
    if (context) await popup(Menu.buildFromTemplate(workspaceItems(context)), context.window, x, y);
  });
  handleUI(IPC_CHANNELS.APP_SHOW_MENU, async (event, x: number, y: number) => {
    const window = BrowserWindow.fromWebContents(event.sender);
    const context = window && windowManager.getWindowByBrowserWindow(window);
    if (!context) return;
    const state = states.get(context.window) ?? emptyState;
    const menu = Menu.buildFromTemplate(menuTemplate(context, state, 'toolbar'));
    applyAvailability(menu, state);
    await popup(menu, context.window, x, y);
  });
}
