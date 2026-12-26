import { registerPage, trusted } from './trusted-ui';
/**
 * Profile Selector Dialog
 * Shows a modal dialog for selecting or creating a profile when opening a new window
 */

import { BrowserWindow, ipcMain } from 'electron';
import * as path from 'path';
import { IPC_CHANNELS } from '@shared/ipc-channels';
import { profileManager } from './profile-manager';

let selectorWindow: BrowserWindow | null = null;
let resolveSelection: ((profileId: string | null) => void) | null = null;
let selectionPromise: Promise<string | null> | null = null;

/**
 * Show the profile selector dialog
 * @returns Promise that resolves with the selected profile ID, or null if cancelled
 */
export function showProfileSelector(parentWindow?: BrowserWindow): Promise<string | null> {
  // Share the result with callers while the dialog is open.
  if (selectionPromise) {
    if (selectorWindow && !selectorWindow.isDestroyed()) {
      selectorWindow.focus();
    }
    return selectionPromise;
  }

  selectionPromise = new Promise((resolve) => {
    resolveSelection = resolve;
    const height = Math.min(560, 250 + profileManager.getAllProfiles().length * 60);

    // Calculate position relative to parent
    let x: number | undefined;
    let y: number | undefined;
    if (parentWindow) {
      const position = parentWindow.getPosition();
      const size = parentWindow.getSize();
      const parentX = position[0] ?? 0;
      const parentY = position[1] ?? 0;
      const parentWidth = size[0] ?? 800;
      const parentHeight = size[1] ?? 600;
      x = Math.round(parentX + (parentWidth - 400) / 2);
      y = Math.round(parentY + (parentHeight - height) / 2);
    }

    const window = new BrowserWindow({
      width: 400,
      height,
      x,
      y,
      parent: parentWindow,
      modal: !!parentWindow,
      show: false,
      resizable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      title: 'Select Profile',
      backgroundColor: '#1e1e1e',
      webPreferences: {
        preload: path.join(__dirname, 'profile-selector-preload.js'),
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
      },
    });
    selectorWindow = window;

    // Load the HTML file
    const htmlPath = path.join(__dirname, '..', 'renderer', 'profile-selector.html');
    registerPage(window, 'selector', htmlPath);
    window.loadFile(htmlPath).catch((err) => {
      console.error('[ProfileSelector] Failed to load HTML:', err);
      if (selectorWindow === window) cleanup(null);
    });

    // Show when ready
    window.once('ready-to-show', () => {
      if (selectorWindow === window && !window.isDestroyed()) window.show();
    });

    // Handle window close
    window.on('closed', () => {
      if (selectorWindow === window) cleanup(null);
    });
  });

  return selectionPromise;
}

/**
 * Handle selection result from the dialog
 */
function handleSelectionResult(
  event: Electron.IpcMainEvent,
  data: { profileId?: string; cancelled?: boolean }
): void {
  if (!trusted(event, ['selector']) || !selectorWindow || event.sender !== selectorWindow.webContents) return;

  if (data.cancelled) {
    cleanup(null);
  } else if (data.profileId && profileManager.hasProfile(data.profileId)) {
    cleanup(data.profileId);
  }
}

function handleResize(event: Electron.IpcMainEvent, height: number): void {
  if (!trusted(event, ['selector']) || !selectorWindow || event.sender !== selectorWindow.webContents || !Number.isFinite(height)) return;
  const window = selectorWindow;
  const nextHeight = Math.max(250, Math.min(560, Math.ceil(height)));
  const currentHeight = window.getContentSize()[1] ?? nextHeight;
  if (currentHeight === nextHeight) return;
  const [x, y] = window.getPosition();
  window.setContentSize(400, nextHeight);
  window.setPosition(x ?? 0, Math.max(0, (y ?? 0) - Math.round((nextHeight - currentHeight) / 2)));
}

/**
 * Cleanup and resolve the promise
 */
function cleanup(profileId: string | null): void {
  const window = selectorWindow;
  const resolve = resolveSelection;
  selectorWindow = null;
  resolveSelection = null;
  selectionPromise = null;

  if (window && !window.isDestroyed()) {
    window.close();
  }
  resolve?.(profileId);
}

/**
 * Setup IPC handlers for the profile selector
 */
export function setupProfileSelectorIPC(): void {
  ipcMain.on(IPC_CHANNELS.PROFILE_SELECTOR_RESULT, handleSelectionResult);
  ipcMain.on(IPC_CHANNELS.PROFILE_SELECTOR_RESIZE, handleResize);
}

/**
 * Cleanup IPC handlers
 */
export function cleanupProfileSelectorIPC(): void {
  ipcMain.removeListener(IPC_CHANNELS.PROFILE_SELECTOR_RESULT, handleSelectionResult);
  ipcMain.removeListener(IPC_CHANNELS.PROFILE_SELECTOR_RESIZE, handleResize);
}
