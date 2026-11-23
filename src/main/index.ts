import { handleUI, trusted } from './trusted-ui';
import { app, BrowserWindow, ipcMain, dialog } from 'electron';
import { refreshApplicationMenu, setupMenus } from './menus';
import { windowManager } from './window-manager';
import { tileViewManager } from './tile-view-manager';
import { extensionManager } from './extension-manager';
import { profileManager } from './profile-manager';
import { setupProfileSelectorIPC } from './profile-selector';
import { registerTileIpcHandlers } from './ipc-tile-bridge';
import { pendingStateWrites, getAllWindowIds, clearAllState } from './persistence';
import type { AppState, WorkspaceUpdate } from '@shared/workspace';
import { IPC_CHANNELS } from '@shared/ipc-channels';
import type { OverlayUpdatePayload } from '@shared/overlay-types';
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

handleUI('save-app-state', (event, state: AppState) => {
  const webContents = event.sender;
  const browserWindow = BrowserWindow.fromWebContents(webContents);
  if (!browserWindow) return false;
  const context = windowManager.getWindowByBrowserWindow(browserWindow);
  if (context) {
    const write = windowManager.saveWindowState(context.id, state);
    if (browserWindow.isFocused()) refreshApplicationMenu();
    return write;
  }
  return false;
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

handleUI('exit-window-fullscreen', (event) => {
  const webContents = event.sender;
  const browserWindow = BrowserWindow.fromWebContents(webContents);
  if (browserWindow && !browserWindow.isDestroyed() && browserWindow.isFullScreen()) {
    browserWindow.setFullScreen(false);
  }
});

// Overlay update handler - receives tile states from main renderer, forwards to overlay
handleUI(IPC_CHANNELS.OVERLAY_UPDATE_TILES, (event, payload: OverlayUpdatePayload) => {
  const webContents = event.sender;
  const browserWindow = BrowserWindow.fromWebContents(webContents);
  if (!browserWindow) return;

  const context = windowManager.getWindowByBrowserWindow(browserWindow);
  if (context) {
    windowManager.updateOverlayTiles(context.id, payload);
  }
});

// Extension registration control - pause during workspace switches to prevent listener leaks
handleUI(IPC_CHANNELS.EXTENSION_PAUSE_REGISTRATION, () => {
  extensionManager.pauseRegistration();
});

handleUI(IPC_CHANNELS.EXTENSION_RESUME_REGISTRATION, async () => {
  await extensionManager.resumeRegistration();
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

/**
 * Show dialog to ask user whether to restore previous session
 */
async function showRestoreSessionDialog(): Promise<boolean> {
  const result = await dialog.showMessageBox({
    type: 'question',
    buttons: ['Start Fresh', 'Restore Session'],
    defaultId: 1,
    cancelId: 0,
    title: 'Restore Session',
    message: 'Would you like to restore your previous session?',
    detail: 'Your previous windows and workspaces can be restored.',
  });

  // Button index 1 = "Restore Session"
  return result.response === 1;
}

/**
 * Initialize windows on app startup
 */
async function initializeWindows(): Promise<void> {
  const savedWindowIds = getAllWindowIds();

  if (savedWindowIds.length > 0) {
    // There are saved windows, ask user what to do
    const shouldRestore = await showRestoreSessionDialog();

    if (shouldRestore) {
      // Restore all saved windows
      windowManager.restoreAllWindows();
    } else {
      // Clear saved state and start fresh
      clearAllState();
      windowManager.createWindow();
    }
  } else {
    // No saved windows, create a new one
    windowManager.createWindow();
  }
}

// App lifecycle
void app.whenReady().then(async () => {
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
  extensionManager.setWindowGetter(windowGetter);

  // Initialize extension support
  await extensionManager.initialize();

  // Connect TileViewManager to ExtensionManager (only if extensions are enabled)
  if (extensionManager.isEnabled()) {
    tileViewManager.setExtensionCallbacks({
      onTileCreated: (tileId, windowId) => {
        extensionManager.registerTile(tileId, windowId);
      },
      onTileDestroyed: (tileId) => {
        extensionManager.unregisterTile(tileId);
      },
      onTileFocused: (tileId) => {
        extensionManager.selectTile(tileId);
      },
    });
  }

  // Initialize windows (may show restore dialog)
  void initializeWindows();

  app.on('activate', () => {
    // On macOS, re-create window when dock icon is clicked and no windows are open
    if (windowManager.getWindowCount() === 0) {
      windowManager.createWindow();
    }
  });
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
