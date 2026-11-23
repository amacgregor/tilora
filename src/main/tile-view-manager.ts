import { observeTileMedia } from './media-diagnostics';
import { configureSitePermissions } from './site-permissions';
/**
 * TileViewManager - Manages WebContentsView instances for tiles
 *
 * This replaces the webview-based approach with main-process controlled views.
 * Requires Electron 29+ for WebContentsView support.
 */

import { WebContentsView, BrowserWindow, session } from 'electron';
import { Module } from 'node:module';
import type {
  Bounds,
  NavigationStateUpdate,
  AudioStateUpdate,
  ErrorUpdate,
  FaviconUpdate,
} from '@shared/tile-ipc';
import { IPC_CHANNELS } from '@shared/ipc-channels';
import { DEFAULT_PREFERENCES, TILE_LIFECYCLE, WINDOW_CONFIG } from '@shared/constants';
import { getProfilePartition } from '@shared/profile';
import { DEFAULT_PROFILE_ID } from '@shared/workspace';

// Extension registration callback type
type ExtensionCallback = {
  onTileCreated?: (tileId: string, windowId: string) => void;
  onTileDestroyed?: (tileId: string) => void;
  onTileFocused?: (tileId: string) => void;
};

type TileContextMenuHandler = (window: BrowserWindow, view: WebContentsView, viewId: string,
  params?: Electron.ContextMenuParams) => void;

/**
 * Internal representation of a managed tile view
 */
interface ManagedTileView {
  id: string;
  view: WebContentsView;
  windowId: string;
  bounds: Bounds;
  title: string;
  isMuted: boolean;
  isAudioPlaying: boolean;
  isLoading: boolean;
}

// Check if we're on Linux - need injected CSS indicators instead of overlay
export function allowedTileUrl(url: string): boolean {
  const parsed = URL.parse(url);
  return parsed?.protocol === 'https:' || parsed?.protocol === 'http:' || url === 'about:blank';
}

const isLinux = process.platform === 'linux';

/**
 * Manages WebContentsView instances for all windows
 */
export class TileViewManager {
  private views: Map<string, ManagedTileView> = new Map();
  private windowViews: Map<string, Set<string>> = new Map(); // windowId -> tileIds
  private lastFocusedId: Map<string, string> = new Map(); // windowId -> tileId
  private contextMenuHandler?: TileContextMenuHandler;
  private extensionCallbacks: ExtensionCallback = {};
  private extensionPreload: string | undefined;

  // Window to profile mapping for per-profile sessions
  private windowProfiles: Map<string, string> = new Map(); // windowId -> profileId

  setContextMenuHandler(handler: TileContextMenuHandler): void {
    this.contextMenuHandler = handler;
  }

  /**
   * Set the profile for a window
   */
  setWindowProfile(windowId: string, profileId: string): void {
    this.windowProfiles.set(windowId, profileId);
    console.log(`[TileViewManager] Window ${windowId} using profile: ${profileId}`);
  }

  ownsView(windowId: string | null, tileId: string): boolean {
    return !!windowId && this.views.get(tileId)?.windowId === windowId;
  }

  getWindowProfile(windowId: string): string {
    return this.windowProfiles.get(windowId) || DEFAULT_PROFILE_ID;
  }

  /**
   * Get session for a specific window (based on its profile)
   */
  getSessionForWindow(windowId: string): Electron.Session {
    const profileId = this.getWindowProfile(windowId);
    const partition = getProfilePartition(profileId);
    const profileSession = session.fromPartition(partition);
    configureSitePermissions(profileSession, contents => {
      const id = this.findTileByWebContents(contents);
      const tile = id && this.views.get(id);
      return tile ? this.getWindow(tile.windowId) : null;
    }, __dirname);
    return profileSession;
  }

  /**
   * Get session (legacy - uses default profile)
   * @deprecated Use getSessionForWindow instead
   */
  getSession(): Electron.Session {
    return session.fromPartition(getProfilePartition(DEFAULT_PROFILE_ID));
  }

  /**
   * Create a new tile view
   */
  createView(windowId: string, url?: string): string {
    const window = this.getWindow(windowId);
    if (!window) {
      throw new Error(`Window not found: ${windowId}`);
    }

    const id = crypto.randomUUID();
    const initialUrl = url && allowedTileUrl(url) ? url : (url ? 'about:blank' : DEFAULT_PREFERENCES.defaultUrl);

    // Create WebContentsView with profile-specific session
    const view = new WebContentsView({
      webPreferences: {
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        focusOnNavigation: false,
        session: this.getSessionForWindow(windowId),
        preload: this.extensionPreload,
      },
    });

    // Increase max listeners to prevent warnings during rapid workspace switching
    // electron-chrome-extensions adds multiple listeners per tab
    view.webContents.setMaxListeners(25);

    const managedView: ManagedTileView = {
      id,
      view,
      windowId,
      bounds: { x: 0, y: 0, width: 0, height: 0 },
      title: 'New Tab',
      isMuted: false,
      isAudioPlaying: false,
      isLoading: false,
    };

    this.views.set(id, managedView);

    // Track views per window
    if (!this.windowViews.has(windowId)) {
      this.windowViews.set(windowId, new Set());
    }
    this.windowViews.get(windowId)!.add(id);

    // Add to window's content view
    window.contentView.addChildView(view);

    // Setup event listeners
    this.setupViewEvents(managedView);
    observeTileMedia(id, view.webContents);

    // Load the URL
    void view.webContents.loadURL(initialUrl).catch(() => {});

    // Notify renderer
    window.webContents.send(IPC_CHANNELS.TILE_VIEW_CREATED, { tileId: id, success: true });

    // Notify extension system
    this.extensionCallbacks.onTileCreated?.(id, windowId);

    return id;
  }

  /**
   * Destroy a tile view
   */
  destroyView(id: string): boolean {
    const managedView = this.views.get(id);
    if (!managedView) return false;

    // Notify extension system before destroying
    this.extensionCallbacks.onTileDestroyed?.(id);

    const window = this.getWindow(managedView.windowId);
    if (window && !window.isDestroyed()) {
      window.contentView.removeChildView(managedView.view);
    }

    // Destroy webContents
    if (!managedView.view.webContents.isDestroyed()) {
      managedView.view.webContents.close();
    }

    // Remove from tracking
    this.views.delete(id);
    this.windowViews.get(managedView.windowId)?.delete(id);

    // Update last focused if needed
    if (this.lastFocusedId.get(managedView.windowId) === id) {
      this.lastFocusedId.delete(managedView.windowId);
    }

    return true;
  }

  /**
   * Destroy all views for a window
   */
  destroyAllViewsForWindow(windowId: string): void {
    const viewIds = this.windowViews.get(windowId);
    if (viewIds) {
      for (const id of viewIds) {
        this.destroyView(id);
      }
    }
    this.windowViews.delete(windowId);
    this.lastFocusedId.delete(windowId);
    this.windowProfiles.delete(windowId);
  }

  /**
   * Set bounds for a single tile
   */
  setBounds(id: string, bounds: Bounds): boolean {
    const managedView = this.views.get(id);
    if (!managedView) return false;

    managedView.bounds = bounds;
    managedView.view.setBounds({
      x: Math.round(bounds.x),
      y: Math.round(bounds.y + WINDOW_CONFIG.toolbarHeight),
      width: Math.round(bounds.width),
      height: Math.round(bounds.height),
    });

    return true;
  }

  /**
   * Batch set bounds for multiple tiles (more efficient)
   */
  batchSetBounds(updates: Array<{ id: string; bounds: Bounds }>): void {
    for (const update of updates) {
      this.setBounds(update.id, update.bounds);
    }
  }

  /**
   * Navigate to a URL
   */
  navigate(id: string, url: string): boolean {
    const managedView = this.views.get(id);
    if (!managedView) return false;

    let finalUrl = url;
    // Add protocol if missing
    if (!url.match(/^[a-zA-Z][a-zA-Z0-9+.-]*:/)) {
      if (url.includes('.') && !url.includes(' ')) {
        finalUrl = `https://${url}`;
      } else {
        finalUrl = `https://www.google.com/search?q=${encodeURIComponent(url)}`;
      }
    }

    if (!allowedTileUrl(finalUrl)) return false;
    this.focus(id);
    void managedView.view.webContents.loadURL(finalUrl).catch(() => {});
    return true;
  }

  /**
   * Go back in history
   */
  goBack(id: string): boolean {
    const managedView = this.views.get(id);
    if (!managedView) return false;

    if (managedView.view.webContents.navigationHistory.canGoBack()) {
      managedView.view.webContents.navigationHistory.goBack();
      return true;
    }
    return false;
  }

  /**
   * Go forward in history
   */
  goForward(id: string): boolean {
    const managedView = this.views.get(id);
    if (!managedView) return false;

    if (managedView.view.webContents.navigationHistory.canGoForward()) {
      managedView.view.webContents.navigationHistory.goForward();
      return true;
    }
    return false;
  }

  /**
   * Reload the page
   */
  reload(id: string): boolean {
    const managedView = this.views.get(id);
    if (!managedView) return false;

    managedView.view.webContents.reload();
    return true;
  }

  /**
   * Stop loading
   */
  stop(id: string): boolean {
    const managedView = this.views.get(id);
    if (!managedView) return false;

    managedView.view.webContents.stop();
    return true;
  }

  /**
   * Set muted state
   */
  setMuted(id: string, muted: boolean): boolean {
    const managedView = this.views.get(id);
    if (!managedView) return false;

    managedView.isMuted = muted;
    managedView.view.webContents.setAudioMuted(muted);

    // Update audio indicator (Linux only)
    void this.updateAudioIndicator(id, managedView.isAudioPlaying, muted);

    // Notify renderer
    this.emitAudioState(managedView);

    return true;
  }

  /**
   * Focus a tile view
   */
  focus(id: string): boolean {
    const managedView = this.views.get(id);
    if (!managedView) return false;

    const window = this.getWindow(managedView.windowId);
    if (!window || window.isDestroyed()) return false;

    if (this.lastFocusedId.get(managedView.windowId) === id && managedView.view.webContents.isFocused()) {
      this.emitNavigationState(managedView);
      return true;
    }

    // Adding an existing child raises it without detaching the focused view.
    window.contentView.addChildView(managedView.view);
    managedView.view.webContents.focus();
    this.recordFocus(managedView);
    return true;
  }

  private recordFocus({ id, windowId }: ManagedTileView): void {
    const previous = this.lastFocusedId.get(windowId);
    if (previous === id) return;
    this.lastFocusedId.set(windowId, id);
    if (previous) void this.updateFocusIndicator(previous, false);
    void this.updateFocusIndicator(id, true);
    const window = this.getWindow(windowId);
    if (window && !window.isDestroyed()) {
      window.webContents.send(IPC_CHANNELS.TILE_VIEW_FOCUSED, { tileId: id });
    }
    this.extensionCallbacks.onTileFocused?.(id);
  }

  /**
   * Capture a snapshot of the tile
   */
  async captureSnapshot(id: string): Promise<string> {
    const managedView = this.views.get(id);
    if (!managedView) return '';

    try {
      const image = await managedView.view.webContents.capturePage();
      if (image.isEmpty()) return '';

      const { width, height } = image.getSize();
      const max = TILE_LIFECYCLE.snapshotMaxWidth;
      const thumbnail = Math.max(width, height) > max
        ? image.resize(width >= height ? { width: max } : { height: max })
        : image;
      const jpeg = thumbnail.toJPEG(TILE_LIFECYCLE.snapshotQuality);
      return `data:image/jpeg;base64,${jpeg.toString('base64')}`;
    } catch {
      return '';
    }
  }

  /**
   * Get navigation state for a tile
   */
  getNavigationState(id: string, committedUrl?: string): NavigationStateUpdate | null {
    const managedView = this.views.get(id);
    if (!managedView) return null;

    const webContents = managedView.view.webContents;
    return {
      tileId: id,
      url: committedUrl ?? webContents.getURL(),
      title: webContents.getTitle(),
      canGoBack: webContents.navigationHistory.canGoBack(),
      canGoForward: webContents.navigationHistory.canGoForward(),
      isLoading: webContents.isLoading(),
    };
  }

  /**
   * Get WebContents for a tile (for extension system)
   */
  getWebContents(id: string): Electron.WebContents | null {
    const managedView = this.views.get(id);
    return managedView?.view.webContents || null;
  }

  /**
   * Find tile ID by WebContents
   */
  findTileByWebContents(webContents: Electron.WebContents): string | null {
    for (const [id, view] of this.views) {
      if (view.view.webContents === webContents) {
        return id;
      }
    }
    return null;
  }

  /**
   * Get all views for a window
   */
  getViewsForWindow(windowId: string): ManagedTileView[] {
    const viewIds = this.windowViews.get(windowId);
    if (!viewIds) return [];

    const views: ManagedTileView[] = [];
    for (const id of viewIds) {
      const view = this.views.get(id);
      if (view) views.push(view);
    }
    return views;
  }

  /**
   * Get the last focused tile for a window
   */
  getLastFocusedId(windowId: string): string | null {
    return this.lastFocusedId.get(windowId) || null;
  }

  /**
   * Setup event listeners for a view
   */
  private setupViewEvents(managedView: ManagedTileView): void {
    const { id, view, windowId } = managedView;
    const webContents = view.webContents;

    webContents.on('context-menu', (_event, params) => {
      const window = this.getWindow(windowId);
      if (window && !window.isDestroyed()) this.contextMenuHandler?.(window, view, id, params);
    });

    webContents.on('will-navigate', (event) => {
      if (!allowedTileUrl(event.url)) event.preventDefault();
    });
    webContents.on('will-redirect', (event) => {
      if (event.isMainFrame && !allowedTileUrl(event.url)) event.preventDefault();
    });

    // Navigation events
    webContents.on('did-start-loading', () => {
      managedView.isLoading = true;
      this.emitNavigationState(managedView);
    });

    webContents.on('did-stop-loading', () => {
      managedView.isLoading = false;
      this.emitNavigationState(managedView);
    });

    webContents.on('did-navigate', (_event, url) => {
      this.emitNavigationState(managedView, url);
    });

    webContents.on('did-navigate-in-page', (_event, url, isMainFrame) => {
      if (!isMainFrame) return;
      this.emitNavigationState(managedView, url);
    });

    webContents.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
      if (!isMainFrame || errorCode === -3) return; // Ignore aborted loads

      const window = this.getWindow(windowId);
      if (window && !window.isDestroyed()) {
        const update: ErrorUpdate = {
          tileId: id,
          errorCode,
          errorDescription,
          validatedURL,
        };
        window.webContents.send(IPC_CHANNELS.TILE_VIEW_LOAD_ERROR, update);
      }
    });

    // Title changes
    webContents.on('page-title-updated', (_event, title) => {
      managedView.title = title;
      const window = this.getWindow(windowId);
      if (window && !window.isDestroyed()) {
        window.webContents.send(IPC_CHANNELS.TILE_VIEW_TITLE_UPDATED, { tileId: id, title });
      }
    });

    // Favicon changes
    webContents.on('page-favicon-updated', (_event, favicons) => {
      const faviconUrl = favicons[0];
      if (faviconUrl) {
        const window = this.getWindow(windowId);
        if (window && !window.isDestroyed()) {
          const update: FaviconUpdate = { tileId: id, faviconUrl };
          window.webContents.send(IPC_CHANNELS.TILE_VIEW_FAVICON, update);
        }
      }
    });

    // Audio events
    webContents.on('media-started-playing', () => {
      managedView.isAudioPlaying = true;
      this.emitAudioState(managedView);
      void this.updateAudioIndicator(id, true, managedView.isMuted);
    });

    webContents.on('media-paused', () => {
      managedView.isAudioPlaying = false;
      this.emitAudioState(managedView);
      void this.updateAudioIndicator(id, false, managedView.isMuted);
    });

    // Focus detection - track when this view gets focused
    const notifyFocus = (): void => this.recordFocus(managedView);

    webContents.on('focus', () => {
      notifyFocus();
      this.emitNavigationState(managedView);
    });

    let altClick = false;
    webContents.on('before-mouse-event', (_event, input) => {
      if (input.type === 'mouseDown') {
        notifyFocus();
        altClick = input.modifiers?.includes('alt') ?? false;
      }
    });
    webContents.on('before-input-event', (event, input) => {
      if (input.type !== 'keyDown') return;
      notifyFocus();
      // Embedded sites own their DOM events. Keep tile commands reachable even
      // when a player consumes both the context menu and its keyboard shortcut.
      if (input.key === 'F10' && input.shift && !input.control && !input.alt && !input.meta &&
          webContents.focusedFrame?.parent && this.contextMenuHandler) {
        event.preventDefault();
        const window = this.getWindow(windowId);
        if (!input.isAutoRepeat && window && !window.isDestroyed()) this.contextMenuHandler(window, view, id);
      }
    });

    // Handle new window requests (middle-click, target="_blank", etc.)
    webContents.setWindowOpenHandler(({ url, disposition }) => {
      if (!allowedTileUrl(url)) return { action: 'deny' };
      // Middle-click or ctrl+click opens in new tile
      if (disposition === 'foreground-tab' || disposition === 'background-tab') {
        // Tell renderer to create a new tile (it manages the layout)
        const window = this.getWindow(windowId);
        if (window && !window.isDestroyed()) {
          window.webContents.send('open-in-new-tile', {
            url,
            focusNew: disposition === 'foreground-tab',
            splitHorizontal: altClick,
          });
        }
        // Reset modifiers after use
        altClick = false;
      } else {
        // Regular click on target="_blank" - open in same tile
        void webContents.loadURL(url).catch(() => {});
      }
      return { action: 'deny' };
    });

    // Keep HTML fullscreen inside the tile.
    webContents.on('enter-html-full-screen', () => {
      const window = this.getWindow(windowId);
      if (window && !window.isDestroyed()) {
        // Prevent window fullscreen
        setImmediate(() => {
          if (window.isFullScreen()) {
            window.setFullScreen(false);
          }
        });

        // Force view to stay within its bounds
        const bounds = managedView.bounds;
        view.setBounds({
          x: Math.round(bounds.x),
          y: Math.round(bounds.y + WINDOW_CONFIG.toolbarHeight),
          width: Math.round(bounds.width),
          height: Math.round(bounds.height),
        });

        window.webContents.send(IPC_CHANNELS.TILE_VIEW_FULLSCREEN, { tileId: id, isFullscreen: true });
      }
    });

    webContents.on('leave-html-full-screen', () => {
      const window = this.getWindow(windowId);
      if (window && !window.isDestroyed()) {
        // Re-apply bounds
        const bounds = managedView.bounds;
        view.setBounds({
          x: Math.round(bounds.x),
          y: Math.round(bounds.y + WINDOW_CONFIG.toolbarHeight),
          width: Math.round(bounds.width),
          height: Math.round(bounds.height),
        });

        window.webContents.send(IPC_CHANNELS.TILE_VIEW_FULLSCREEN, { tileId: id, isFullscreen: false });
      }
    });

    if (isLinux) {
      webContents.ipc.on(IPC_CHANNELS.TILE_VIEW_INDICATOR_CLICK, event => {
        if (event.senderFrame === webContents.mainFrame && managedView.isAudioPlaying) {
          this.setMuted(id, !managedView.isMuted);
        }
      });
      webContents.on('dom-ready', () => {
        if (this.lastFocusedId.get(windowId) === id) void this.updateFocusIndicator(id, true);
      });
    }
  }

  /**
   * Emit navigation state to renderer
   */
  private emitNavigationState(managedView: ManagedTileView, committedUrl?: string): void {
    const window = this.getWindow(managedView.windowId);
    if (!window || window.isDestroyed()) return;

    const state = this.getNavigationState(managedView.id, committedUrl);
    if (state) {
      window.webContents.send(IPC_CHANNELS.TILE_VIEW_NAVIGATION_STATE, state);
    }
  }

  /**
   * Emit audio state to renderer
   */
  private emitAudioState(managedView: ManagedTileView): void {
    const window = this.getWindow(managedView.windowId);
    if (!window || window.isDestroyed()) return;

    const update: AudioStateUpdate = {
      tileId: managedView.id,
      isPlaying: managedView.isAudioPlaying,
      isMuted: managedView.isMuted,
    };
    window.webContents.send(IPC_CHANNELS.TILE_VIEW_AUDIO_STATE, update);
  }

  /**
   * Get BrowserWindow by ID (needs to be provided externally)
   */
  private windowGetter: ((id: string) => BrowserWindow | null) | null = null;

  setWindowGetter(getter: (id: string) => BrowserWindow | null): void {
    this.windowGetter = getter;
  }

  /**
   * Set callbacks for extension integration
   */
  setExtensionCallbacks(callbacks: ExtensionCallback): void {
    this.extensionCallbacks = callbacks;
    this.extensionPreload = undefined;
    if (!callbacks.onTileCreated) return;

    try {
      this.extensionPreload = Module.createRequire(__filename).resolve('electron-chrome-extensions/preload');
    } catch {
      console.warn('[TileViewManager] Could not resolve extension preload script');
    }
  }

  private getWindow(windowId: string): BrowserWindow | null {
    return this.windowGetter?.(windowId) || null;
  }

  /**
   * Update focus indicator for a tile (Linux only - uses injected CSS)
   */
  async updateFocusIndicator(id: string, isFocused: boolean): Promise<void> {
    if (!isLinux) return; // Only needed on Linux

    const managedView = this.views.get(id);
    if (!managedView) return;

    const webContents = managedView.view.webContents;
    if (webContents.isDestroyed()) return;

    // Use JavaScript to add/remove a style element (more reliable than insertCSS)
    const script = `
      (function() {
        const styleId = '__tilora_focus_style';
        let style = document.getElementById(styleId);

        if (${!isFocused}) {
          // Remove focus border
          if (style) style.remove();
          return;
        }

        // Add focus border
        if (!style) {
          style = document.createElement('style');
          style.id = styleId;
          document.head.appendChild(style);
        }
        style.textContent = \`
          html::after {
            content: '';
            position: fixed;
            top: 0;
            left: 0;
            right: 0;
            bottom: 0;
            border: 1px solid #0078d4;
            pointer-events: none;
            z-index: 2147483647;
            box-sizing: border-box;
          }
        \`;
      })();
    `;

    try {
      await webContents.executeJavaScriptInIsolatedWorld(1001, [{ code: script }]);
    } catch {
      // Ignore errors
    }
  }

  /**
   * Update audio indicator for a tile (Linux only - uses injected element)
   */
  async updateAudioIndicator(id: string, isPlaying: boolean, isMuted: boolean): Promise<void> {
    if (!isLinux) return; // Only needed on Linux

    const managedView = this.views.get(id);
    if (!managedView) return;

    const webContents = managedView.view.webContents;
    if (webContents.isDestroyed()) return;

    // Script to add/update/remove audio indicator - using simple text
    const script = `
      (function() {
        const indicatorId = '__tilora_audio_indicator';
        let indicator = document.getElementById(indicatorId);

        if (!${isPlaying}) {
          if (indicator) indicator.remove();
          return;
        }

        if (!indicator) {
          indicator = document.createElement('div');
          indicator.id = indicatorId;
          indicator.style.cssText = 'position:fixed;top:8px;right:8px;background:rgba(0,0,0,0.85);border-radius:6px;padding:8px 14px;cursor:pointer;font-family:system-ui,sans-serif;font-size:13px;font-weight:500;color:white;z-index:2147483647;user-select:none;box-shadow:0 2px 8px rgba(0,0,0,0.3);';
          indicator.onmouseenter = function() { this.style.background = 'rgba(0,0,0,0.95)'; };
          indicator.onmouseleave = function() { this.style.background = 'rgba(0,0,0,0.85)'; };
          document.body.appendChild(indicator);
        }

        indicator.textContent = ${isMuted} ? '[x] Unmute' : '[*] Mute';
      })();
    `;

    try {
      await webContents.executeJavaScriptInIsolatedWorld(1001, [{ code: script }]);
    } catch {
      // Ignore errors
    }
  }


}

// Singleton instance
export const tileViewManager = new TileViewManager();
