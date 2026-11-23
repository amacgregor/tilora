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
  hasTile: false, multipleTiles: false, muted: false, loading: false,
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

function extensionItems(): Item[] {
  return [
    {
      label: 'Install from Chrome Web Store...',
      click: menuAction(async () => {
        // Show input dialog for extension URL/ID
        const focused = BrowserWindow.getFocusedWindow();
        if (!focused) return;

        // Use a prompt-like approach with showMessageBox isn't ideal
        // Instead, we'll use the clipboard or a simple approach
        const { response } = await dialog.showMessageBox(focused, {
          type: 'question',
          buttons: ['Cancel', 'Install from Clipboard'],
          defaultId: 1,
          title: 'Install Extension',
          message: 'Copy a Chrome Web Store extension URL to your clipboard, then click "Install from Clipboard".',
          detail: 'Example: https://chromewebstore.google.com/detail/keeper-password-manager/bfogiafebfohielmmehodmfbbebbbpei',
        });

        if (response === 1) {
          const { clipboard } = await import('electron');
          const clipboardText = (await clipboard.readText()).trim();

          if (!clipboardText) {
            await dialog.showMessageBox(focused, {
              type: 'error',
              title: 'No URL',
              message: 'Clipboard is empty. Please copy a Chrome Web Store URL first.',
            });
            return;
          }

          // Show progress
          const progressWindow = new BrowserWindow({
            width: 350,
            height: 120,
            parent: focused,
            modal: true,
            show: false,
            frame: false,
            resizable: false,
            webPreferences: { nodeIntegration: false, contextIsolation: true },
          });
          await progressWindow.loadURL(`data:text/html,
            <html>
            <body style="font-family: system-ui; display: flex; align-items: center; justify-content: center; height: 100vh; margin: 0; background: #2d2d2d; color: white;">
              <div style="text-align: center;">
                <div style="font-size: 14px; margin-bottom: 10px;">Installing extension...</div>
                <div style="font-size: 12px; color: #888;">Please wait</div>
              </div>
            </body>
            </html>
          `);
          progressWindow.show();

          try {
            const { installExtensionFromWebStore } = await import('./crx-downloader');
            const result = await installExtensionFromWebStore(clipboardText);
            progressWindow.close();

            if (result.success && result.path) {
              // Load the extension
              const ext = await extensionManager.loadExtension(result.path);
              await dialog.showMessageBox(focused, {
                type: 'info',
                title: 'Extension Installed',
                message: `Successfully installed: ${ext?.name || result.name}`,
                detail: 'The extension is now active. You may need to reload tiles for content scripts to take effect.',
              });
            } else {
              await dialog.showMessageBox(focused, {
                type: 'error',
                title: 'Installation Failed',
                message: result.error || 'Unknown error occurred',
              });
            }
          } catch (err) {
            progressWindow.close();
            await dialog.showMessageBox(focused, {
              type: 'error',
              title: 'Installation Failed',
              message: err instanceof Error ? err.message : 'Unknown error',
            });
          }
        }
      }),
    },
    {
      label: 'Load from Folder...',
      click: menuAction(async () => {
        const result = await dialog.showOpenDialog({
          properties: ['openDirectory'],
          title: 'Select Extension Folder',
          message: 'Choose a folder containing a Chrome extension (with manifest.json)',
        });
        const selectedPath = result.filePaths[0];
        if (!result.canceled && selectedPath) {
          const ext = await extensionManager.loadExtension(selectedPath);
          if (ext) {
            await dialog.showMessageBox({
              type: 'info',
              title: 'Extension Loaded',
              message: `Successfully loaded: ${ext.name}`,
            });
          } else {
            await dialog.showMessageBox({
              type: 'error',
              title: 'Failed to Load',
              message: 'Could not load extension. Make sure the folder contains a valid manifest.json',
            });
          }
        }
      }),
    },
    { type: 'separator' },
    {
      label: 'View Loaded Extensions',
      click: menuAction(async () => {
        const extensions = extensionManager.getLoadedExtensions();
        if (extensions.length === 0) {
          await dialog.showMessageBox({
            type: 'info',
            title: 'No Extensions',
            message: 'No extensions are currently loaded.\n\nUse "Install from Chrome Web Store" or "Load from Folder" to add extensions.',
          });
        } else {
          const extList = extensions.map(e => `• ${e.name} (${e.version || 'unknown version'})`).join('\n');
          await dialog.showMessageBox({
            type: 'info',
            title: 'Loaded Extensions',
            message: `${extensions.length} extension(s) loaded:\n\n${extList}`,
          });
        }
      }),
    },
  ];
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
  items.push({ ...command(context, 'New Workspace', 'new-workspace', 'CmdOrCtrl+T'), enabled: !!context });
  return items;
}

function tileActions(context: WindowContext | null, state: TileMenuState): { mute: Item; solo: Item; close: Item } {
  return {
    mute: { ...command(context, state.muted ? 'Unmute This Tile' : 'Mute This Tile', 'toggle-mute', 'Alt+M'), enabled: state.hasTile },
    solo: { ...command(context, 'Unmute Only This Tile', 'mute-all-except-focused', 'Alt+Shift+M'), enabled: state.hasTile },
    close: { ...command(context, 'Close Tile', 'close-tile', 'CmdOrCtrl+W'), enabled: state.multipleTiles },
  };
}

function menuTemplate(context: WindowContext | null, state: TileMenuState, surface: 'toolbar' | 'menubar'): Item[] {
  const window = context?.window;
  const { mute, solo, close } = tileActions(context, state);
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
  const inspect: Item = {
    label: 'Inspect Tilora Interface', accelerator: 'F12', enabled: !!window,
    click: () => window?.webContents.toggleDevTools(),
  };
  const edit: Item = { label: 'Edit', submenu: [
    { role: 'undo' }, { role: 'redo' }, separator, { role: 'cut' },
    { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' },
  ] };
  const navigate: Item = { label: 'Navigate', submenu: [
    command(context, 'Back', 'go-back', 'Alt+Left'),
    command(context, 'Forward', 'go-forward', 'Alt+Right'),
    command(context, state.loading ? 'Stop Loading' : 'Reload Tile', 'reload-tile', 'CmdOrCtrl+R'),
    separator,
    { label: 'Focus Address Bar', accelerator: 'CmdOrCtrl+L', enabled: !!window, click: () => {
      window?.webContents.focus();
      window?.webContents.send('focus-url-bar');
    } },
  ] };
  const workspaces: Item = { label: 'Workspaces', submenu: workspaceItems(context) };
  const extensions: Item[] = extensionManager.isEnabled() ? [{ label: 'Extensions', submenu: extensionItems() }] : [];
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
      ...split, { label: 'Arrange Tiles', submenu: arrange, enabled: arrange.length > 0 }, close, separator,
      workspaces, navigate, edit, ...extensions,
      { label: 'Window', submenu: [
        newWindow, separator, fullscreen, ...windowItems, separator, inspect, separator, closeWindow, { role: 'quit' },
      ] },
    ];
  }

  const file: Item[] = [newWindow, closeWindow];
  if (process.platform !== 'darwin') file.push(separator, { role: 'quit' });
  const template: Item[] = [
    { label: 'File', submenu: file }, edit, { label: 'View', submenu: [fullscreen, separator, inspect] },
    { label: 'Tiles', submenu: [...split, close, separator, ...directionGroups] },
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
    context?.appState.workspaces.map(w => [w.id, w.name]), state.muted, state.loading]);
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
  tileViewManager.setContextMenuHandler((window, view, id, params) => {
    showTileContextMenu(window, view, id, params, states.get(window)?.multipleTiles ?? false);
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
