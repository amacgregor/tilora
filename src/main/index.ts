import { watchPaneColor } from './pane-theme';
import { handleUI, trusted } from './trusted-ui';
import { app, BrowserWindow, ipcMain } from 'electron';
import { refreshApplicationMenu, setupMenus } from './menus';
import { windowManager } from './window-manager';
import { tileViewManager } from './tile-view-manager';
import { sendShortsPreference } from './youtube-shorts';
import { extensionManager } from './extension-manager';
import { profileManager } from './profile-manager';
import { setupProfileSelectorIPC } from './profile-selector';
import { registerTileIpcHandlers } from './ipc-tile-bridge';
import { pendingStateWrites } from './persistence';
import { initializeWindows } from './session-start';
import type { WorkspaceUpdate } from '@shared/workspace';
import { IPC_CHANNELS } from '@shared/ipc-channels';
import type { Profile } from '@shared/profile';

// Enable autoplay for audio/video (required for YouTube, etc.)
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');

handleUI('get-window-bounds', (event) => {
  const webContents = event.sender;
  const browserWindow = BrowserWindow.fromWebContents(webContents);
  if (!browserWindow) return { width: 800, height: 600 };
  const size = browserWindow.getContentSize();
  return { width: size[0] ?? 800, height: size[1] ?? 600 };
});

handleUI('get-window-id', (event) => {
  const webContents = event.sender;
  const browserWindow = BrowserWindow.fromWebContents(webContents);
  if (!browserWindow) return null;
  const context = windowManager.getWindowByBrowserWindow(browserWindow);
  return context?.id || null;
});

handleUI('load-app-state', (event) => {
  const webContents = event.sender;
  const browserWindow = BrowserWindow.fromWebContents(webContents);
  if (!browserWindow) return null;
  const context = windowManager.getWindowByBrowserWindow(browserWindow);
  return context?.appState || null;
});

function saveWorkspaceUpdate(event: Pick<Electron.IpcMainInvokeEvent, 'sender'>, update: WorkspaceUpdate): Promise<boolean> | false {
  const window = BrowserWindow.fromWebContents(event.sender);
  const context = window && windowManager.getWindowByBrowserWindow(window);
  if (!context || typeof update?.activeWorkspaceId !== 'string' || !Array.isArray(update.workspaces) ||
      update.workspaces.length > 2 || !update.workspaces.every(w =>
        typeof w?.id === 'string' && typeof w.name === 'string' && w.layout && Array.isArray(w.tiles))) return false;
  const workspaces = new Map(context.appState.workspaces.map(workspace => [workspace.id, workspace]));
  for (const workspace of update.workspaces) workspaces.set(workspace.id, workspace);
  const write = windowManager.saveWindowState(context.id, {
    ...context.appState, workspaces: [...workspaces.values()], activeWorkspaceId: update.activeWorkspaceId,
  });
  if (context.window.isFocused()) refreshApplicationMenu();
  return write;
}

handleUI('save-workspaces', saveWorkspaceUpdate);

// On unload the renderer waits only for the main process to accept the final
// snapshot. The disk write stays asynchronous and will-quit drains the queue.
ipcMain.on('flush-workspaces', (event, update: WorkspaceUpdate) => {
  event.returnValue = trusted(event, ['workspace']) && saveWorkspaceUpdate(event, update) !== false;
});

// Profile management handlers
handleUI(IPC_CHANNELS.PROFILE_LIST, () => {
  return profileManager.getAllProfiles();
}, ['workspace', 'selector']);

handleUI(IPC_CHANNELS.PROFILE_GET, (_event, profileId: string) => {
  return profileManager.getProfile(profileId);
});

handleUI(IPC_CHANNELS.PROFILE_GET_DEFAULT, () => {
  return profileManager.getDefaultProfile();
}, ['workspace', 'selector']);

handleUI(IPC_CHANNELS.PROFILE_CREATE, (_event, name: string, color?: string) => {
  return profileManager.createProfile(name, color);
}, ['workspace', 'selector']);

handleUI(IPC_CHANNELS.PROFILE_UPDATE, (_event, profileId: string, updates: Partial<Pick<Profile, 'name' | 'color'>>) => {
  return profileManager.updateProfile(profileId, updates);
});

handleUI(IPC_CHANNELS.PROFILE_DELETE, (_event, profileId: string) => {
  if (windowManager.getAllWindows().some(w => w.profileId === profileId)) return false;
  return profileManager.deleteProfile(profileId);
});

handleUI(IPC_CHANNELS.PROFILE_SET_DEFAULT, (_event, profileId: string) => {
  return profileManager.setDefaultProfile(profileId);
});

// Get current window's profile
handleUI(IPC_CHANNELS.GET_WINDOW_PROFILE, (event) => {
  const webContents = event.sender;
  const browserWindow = BrowserWindow.fromWebContents(webContents);
  if (!browserWindow) return null;
  const context = windowManager.getWindowByBrowserWindow(browserWindow);
  if (!context) return null;
  return profileManager.getProfile(context.profileId);
});

// App lifecycle
void app.whenReady().then(async () => {
  watchPaneColor(color => windowManager.setPaneColor(color));
  // Setup menu first (shared across all windows)
  setupMenus();

  // Setup profile selector IPC handlers
  setupProfileSelectorIPC();

  // Register tile IPC handlers
  registerTileIpcHandlers();

  // Connect TileViewManager to WindowManager
  const windowGetter = (windowId: string): BrowserWindow | null => {
    const context = windowManager.getWindowById(windowId);
    return context?.window || null;
  };
  tileViewManager.setWindowGetter(windowGetter);
  tileViewManager.setTileCallbacks({
    onTileCreated: (id, windowId) => {
      const contents = tileViewManager.getWebContents(id);
      const profile = tileViewManager.getWindowProfile(windowId);
      contents?.on('dom-ready', () => sendShortsPreference(contents, profile));
      extensionManager.registerTile(id, windowId);
    },
    onTileFocused: id => extensionManager.selectTile(id),
  });

  // Initialize windows (may show restore dialog)
  await initializeWindows(windowManager);

  app.on('activate', () => {
    // On macOS, re-create window when dock icon is clicked and no windows are open
    if (windowManager.getWindowCount() === 0) {
      windowManager.createWindow();
    }
  });
}).catch(error => {
  console.error('Window initialization failed', error);
  app.quit();
});

app.on('will-quit', event => {
  const writes = pendingStateWrites();
  if (writes) {
    event.preventDefault();
    void writes.then(() => app.quit());
  }
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

process.on('uncaughtException', (error) => {
  console.error('Uncaught Exception:', error);
});

process.on('unhandledRejection', (reason, promise) => {
  console.error('Unhandled Rejection at:', promise, 'reason:', reason);
});
