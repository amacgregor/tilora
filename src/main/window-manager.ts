import { IPC_CHANNELS } from '@shared/ipc-channels';
import { registerPage } from './trusted-ui';
/**
 * WindowManager - Manages multiple application windows
 * Each window has its own isolated set of workspaces
 */

import { app, BrowserWindow, screen } from 'electron';
import * as path from 'path';
import { APP_NAME, WINDOW_CONFIG } from '@shared/constants';
import {
  loadAppState,
  saveAppState,
  registerWindow,
  saveInitialState,
  deleteWindowState,
  getAllWindowIds,
} from './persistence';
import { createDefaultAppState, generateWindowId, type AppState, type WindowGeometry, DEFAULT_PROFILE_ID } from '@shared/workspace';
import { tileViewManager } from './tile-view-manager';
import { profileManager } from './profile-manager';

/**
 * Context for a managed window
 */
export interface WindowContext {
  id: string;
  profileId: string;
  window: BrowserWindow;
  appState: AppState;
}

/**
 * Manages multiple application windows
 */
export class WindowManager {
  private windows: Map<string, WindowContext> = new Map();
  private paneColor = 'Highlight';

  setPaneColor(color: string): void {
    this.paneColor = color;
    for (const { window } of this.windows.values()) this.sendPaneColor(window);
  }

  private sendPaneColor(window: BrowserWindow, active = window.isFocused()): void {
    if (!window.isDestroyed()) window.webContents.send(IPC_CHANNELS.PANE_FOCUS_COLOR, active ? this.paneColor : 'transparent');
  }

  private geometrySaveTimers: Map<string, NodeJS.Timeout> = new Map();
  private readonly contexts = new WeakMap<BrowserWindow, WindowContext>();

  /**
   * Create a new window
   * @param windowId Optional ID for the window (for restoring existing windows)
   * @param profileId Optional profile ID for the window's session
   * @returns The created window context
   */
  createWindow(windowId?: string, profileId?: string): WindowContext {
    const id = windowId || generateWindowId();
    const appState = windowId ? loadAppState(windowId) : createDefaultAppState(id);
    const profile = windowId ? profileManager.getProfile(appState.profileId) :
      profileId ? profileManager.getProfile(profileId) : profileManager.getDefaultProfile();
    if (!profile) throw new Error('Window profile is unavailable');
    if (!windowId) {
      appState.profileId = profile.id;
      if (!saveInitialState(appState)) throw new Error('Initial window write failed');
      registerWindow(id);
    }

    // Determine window geometry
    const geometry = this.getValidGeometry(appState.geometry);

    const window = new BrowserWindow({
      width: geometry.width,
      height: geometry.height,
      x: geometry.x,
      y: geometry.y,
      minWidth: WINDOW_CONFIG.minWidth,
      minHeight: WINDOW_CONFIG.minHeight,
      title: APP_NAME,
      backgroundColor: '#1e1e1e',
      fullscreenable: true,
      autoHideMenuBar: true,
      webPreferences: {
        nodeIntegration: false,
        contextIsolation: true,
        devTools: !app.isPackaged,
        sandbox: true,
        preload: path.join(__dirname, 'preload.js'),
      },
    });

    // Increase max listeners to prevent warnings during rapid workspace switching
    // electron-chrome-extensions adds multiple listeners per window
    window.setMaxListeners(25);
    window.webContents.setMaxListeners(25);

    // Set window ID for IPC bridge to identify
    (window as BrowserWindow & { tiloraWindowId: string }).tiloraWindowId = id;

    // Set window title with profile name
    const windowTitle = profile.id === DEFAULT_PROFILE_ID
      ? APP_NAME
      : `${APP_NAME} - ${profile.name}`;
    window.setTitle(windowTitle);

    // Register window's profile with tile view manager for session isolation
    tileViewManager.setWindowProfile(id, profile.id);

    // Maximize if that was the saved state
    if (geometry.isMaximized) {
      window.maximize();
    }

    window.on('focus', () => this.sendPaneColor(window, true));
    window.on('blur', () => this.sendPaneColor(window, false));
    window.webContents.on('dom-ready', () => this.sendPaneColor(window));

    // Load the renderer
    const rendererPath = path.join(__dirname, '../renderer/index.html');
    registerPage(window, 'workspace', rendererPath);
    void window.loadFile(rendererPath);

    // Save geometry on move/resize (debounced)
    window.on('move', () => this.debouncedSaveGeometry(id));
    window.on('resize', () => this.debouncedSaveGeometry(id));

    // Handle window close
    window.on('closed', () => {
      this.handleWindowClosed(id);
    });

    // Save geometry before close
    window.on('close', () => {
      this.saveWindowGeometry(id);
    });

    // Create and store context
    const context: WindowContext = {
      id,
      profileId: profile.id,
      window,
      appState,
    };

    this.windows.set(id, context);
    this.contexts.set(window, context);

    return context;
  }

  /**
   * Close a window by ID
   */
  closeWindow(windowId: string): void {
    const context = this.windows.get(windowId);
    if (context && !context.window.isDestroyed()) {
      context.window.close();
    }
  }

  /**
   * Get window context by ID
   */
  getWindowById(windowId: string): WindowContext | undefined {
    return this.windows.get(windowId);
  }

  /**
   * Get window context by BrowserWindow instance
   */
  getWindowByBrowserWindow(bw: BrowserWindow): WindowContext | undefined {
    return this.contexts.get(bw);
  }

  /**
   * Get the currently focused window context
   */
  getFocusedWindow(): WindowContext | null {
    const focused = BrowserWindow.getFocusedWindow();
    if (focused) {
      return this.getWindowByBrowserWindow(focused) || null;
    }
    return null;
  }

  /**
   * Get all window contexts
   */
  getAllWindows(): WindowContext[] {
    return Array.from(this.windows.values());
  }

  /**
   * Get the number of open windows
   */
  getWindowCount(): number {
    return this.windows.size;
  }

  /**
   * Send a message to the focused window's renderer
   */
  sendToFocusedRenderer(channel: string, ...args: unknown[]): void {
    const focused = this.getFocusedWindow();
    if (focused && !focused.window.isDestroyed()) {
      focused.window.webContents.send(channel, ...args);
    }
  }

  /**
   * Send a message to a specific window's renderer
   */
  sendToRenderer(windowId: string, channel: string, ...args: unknown[]): void {
    const context = this.windows.get(windowId);
    if (context && !context.window.isDestroyed()) {
      context.window.webContents.send(channel, ...args);
    }
  }

  /**
   * Restore all windows from persistence
   * Called on app startup
   */
  restoreAllWindows(): number {
    let skipped = 0;
    for (const id of getAllWindowIds()) {
      try {
        this.createWindow(id);
      } catch (error) {
        console.warn('Skipped saved window', id, error);
        skipped++;
      }
    }
    if (!this.windows.size) this.createWindow();
    return skipped;
  }

  /**
   * Save app state for a window
   */
  async saveWindowState(windowId: string, state: AppState): Promise<boolean> {
    const context = this.windows.get(windowId);
    if (context) {
      if (!Array.isArray(state?.workspaces) || !state.workspaces.some(w => w?.id === state.activeWorkspaceId)) return false;
      context.appState = {
        ...context.appState, workspaces: state.workspaces, activeWorkspaceId: state.activeWorkspaceId,
        windowId, profileId: context.profileId,
      };
      return saveAppState(context.appState);
    }
    return false;
  }

  /**
   * Update and save window geometry
   */
  saveWindowGeometry(windowId: string): void {
    const context = this.windows.get(windowId);
    if (!context || context.window.isDestroyed()) return;

    if (context.window.isFullScreen()) return;
    const isMaximized = context.window.isMaximized();
    const bounds = context.window.getBounds();

    const geometry: WindowGeometry = {
      x: bounds.x,
      y: bounds.y,
      width: bounds.width,
      height: bounds.height,
      isMaximized,
    };

    context.appState.geometry = geometry;
    void saveAppState(context.appState);
  }

  /**
   * Validate and adjust geometry to ensure window is visible on screen
   */
  private getValidGeometry(geometry?: WindowGeometry): WindowGeometry {
    const defaultGeometry: WindowGeometry = {
      width: WINDOW_CONFIG.defaultWidth,
      height: WINDOW_CONFIG.defaultHeight,
    };

    if (!geometry) {
      return defaultGeometry;
    }

    // Get all displays
    const displays = screen.getAllDisplays();

    // Check if the saved position is visible on any display
    if (geometry.x !== undefined && geometry.y !== undefined) {
      const isVisible = displays.some((display) => {
        const { x, y, width, height } = display.bounds;
        // Check if at least part of the window is visible
        return (
          geometry.x! < x + width &&
          geometry.x! + geometry.width > x &&
          geometry.y! < y + height &&
          geometry.y! + geometry.height > y
        );
      });

      if (isVisible) {
        return geometry;
      }
    }

    // Position is invalid or off-screen, use default dimensions but no position
    // (let the OS decide where to place it)
    return {
      width: geometry.width || defaultGeometry.width,
      height: geometry.height || defaultGeometry.height,
      isMaximized: geometry.isMaximized,
    };
  }

  /**
   * Debounced geometry save to avoid excessive disk writes
   */
  private debouncedSaveGeometry(windowId: string): void {
    // Clear existing timer
    const existingTimer = this.geometrySaveTimers.get(windowId);
    if (existingTimer) {
      clearTimeout(existingTimer);
    }

    // Set new timer
    const timer = setTimeout(() => {
      this.saveWindowGeometry(windowId);
      this.geometrySaveTimers.delete(windowId);
    }, 500);

    this.geometrySaveTimers.set(windowId, timer);
  }

  /**
   * Handle window closed event
   */
  private handleWindowClosed(windowId: string): void {
    // Clear any pending geometry save timer
    const timer = this.geometrySaveTimers.get(windowId);
    if (timer) {
      clearTimeout(timer);
      this.geometrySaveTimers.delete(windowId);
    }

    tileViewManager.destroyAllViewsForWindow(windowId);

    // Remove from tracked windows
    const context = this.windows.get(windowId);
    if (context) this.contexts.delete(context.window);
    this.windows.delete(windowId);

    // Note: We don't delete the window state here, so it can be restored
    // If the user wants to truly close a window and remove its state,
    // that would be a separate "Close and Forget" action
  }

  /**
   * Close all windows (for app quit)
   */
  closeAllWindows(): void {
    for (const context of this.windows.values()) {
      if (!context.window.isDestroyed()) {
        context.window.close();
      }
    }
  }

  /**
   * Delete a window's persisted state
   */
  deleteWindowPersistence(windowId: string): void {
    deleteWindowState(windowId);
  }
}

// Singleton instance
export const windowManager = new WindowManager();
