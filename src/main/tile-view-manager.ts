import { observeTileMedia } from './media-diagnostics';
import { configureSitePermissions } from './site-permissions';
/**
 * TileViewManager - Manages WebContentsView instances for tiles
 *
 * This replaces the webview-based approach with main-process controlled views.
 * Requires Electron 29+ for WebContentsView support.
 */

import { WebContentsView, BrowserWindow, session } from 'electron';
import type {
  Bounds,
  NavigationStateUpdate,
  BoundsUpdate,
  AudioStateUpdate,
  ErrorUpdate,
  FaviconUpdate,
} from '@shared/tile-ipc';
import { IPC_CHANNELS } from '@shared/ipc-channels';
import { DEFAULT_PREFERENCES, TILE_LIFECYCLE, WINDOW_CONFIG } from '@shared/constants';
import { getProfilePartition } from '@shared/profile';
import { DEFAULT_PROFILE_ID } from '@shared/workspace';

// Native tile lifecycle callbacks
type TileCallback = {
  onTileCreated?: (tileId: string, windowId: string) => void;
  onTileFocused?: (tileId: string) => void;
};

type TileContextMenuHandler = (window: BrowserWindow, view: WebContentsView, viewId: string,
  params?: Electron.ContextMenuParams) => void;

/**
 * Internal representation of a managed tile view
 */
interface ManagedTileView {
  htmlFullscreen: boolean;
  id: string;
  view: WebContentsView;
  windowId: string;
  bounds: Bounds;
  title: string;
  isMuted: boolean;
  isAudioPlaying: boolean;
  isLoading: boolean;
}

export function allowedTileUrl(url: string): boolean {
  const parsed = URL.parse(url);
  return parsed?.protocol === 'https:' || parsed?.protocol === 'http:' || url === 'about:blank';
}

/**
 * Manages WebContentsView instances for all windows
 */
export class TileViewManager {
  private readonly guardedSessions = new WeakSet<Electron.Session>();
  private readonly viewIds = new WeakMap<Electron.WebContents, string>();
  private views: Map<string, ManagedTileView> = new Map();
  private windowViews: Map<string, Set<string>> = new Map(); // windowId -> tileIds
  private lastFocusedId: Map<string, string> = new Map(); // windowId -> tileId
  private contextMenuHandler?: TileContextMenuHandler;
  private tileCallbacks: TileCallback = {};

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
    if (!this.guardedSessions.has(profileSession)) {
      // Browser-initiated navigations can bypass will-navigate.
      profileSession.webRequest.onBeforeRequest({
        urls: ['<all_urls>'], excludeUrls: ['http://*/*', 'https://*/*'], types: ['mainFrame'],
      }, (details, respond) => respond({ cancel: !!details.webContents &&
        this.viewIds.has(details.webContents) && !allowedTileUrl(details.url) }));
      this.guardedSessions.add(profileSession);
    }
    configureSitePermissions(profileSession, contents => {
      const id = this.findTileByWebContents(contents);
      const tile = id && this.views.get(id);
      return tile ? this.getWindow(tile.windowId) : null;
    }, __dirname);
    return profileSession;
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
        disableHtmlFullscreenWindowResize: true,
        session: this.getSessionForWindow(windowId),
      },
    });

    // Increase max listeners to prevent warnings during rapid workspace switching
    // electron-chrome-extensions adds multiple listeners per tab
    view.webContents.setMaxListeners(25);

    const managedView: ManagedTileView = {
      htmlFullscreen: false,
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
    this.viewIds.set(view.webContents, id);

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

    // Notify tile observers
    this.tileCallbacks.onTileCreated?.(id, windowId);

    return id;
  }

  /**
   * Destroy a tile view
   */
  destroyView(id: string): boolean {
    const managedView = this.views.get(id);
    if (!managedView) return false;

    const window = this.getWindow(managedView.windowId);
    if (window && !window.isDestroyed()) {
      window.contentView.removeChildView(managedView.view);
    }

    // Destroy webContents
    if (!managedView.view.webContents.isDestroyed()) {
      managedView.view.webContents.close();
    }

    // Remove from tracking
    this.viewIds.delete(managedView.view.webContents);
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
  setBounds(id: string, bounds: Bounds, borderless = false): boolean {
    const managedView = this.views.get(id);
    if (!managedView) return false;

    managedView.bounds = bounds;
    const hideChrome = borderless && managedView.htmlFullscreen;
    // The renderer measures the content area after showing or hiding its toolbar.
    managedView.view.setBounds({
      x: Math.round(bounds.x),
      y: Math.round(bounds.y + (hideChrome ? 0 : WINDOW_CONFIG.toolbarHeight)),
      width: Math.round(bounds.width),
      height: Math.round(bounds.height),
    });

    return true;
  }

  /**
   * Batch set bounds for multiple tiles (more efficient)
   */
  batchSetBounds(updates: BoundsUpdate[]): void {
    for (const update of updates) {
      this.setBounds(update.id, update.bounds, update.borderless);
      if (update.visible !== undefined) this.views.get(update.id)?.view.setVisible(update.visible);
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
    const window = this.getWindow(windowId);
    if (window && !window.isDestroyed()) {
      window.webContents.send(IPC_CHANNELS.TILE_VIEW_FOCUSED, { tileId: id });
    }
    this.tileCallbacks.onTileFocused?.(id);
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
    return this.viewIds.get(webContents) ?? null;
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

    webContents.on('audio-state-changed', ({ audible }) => {
      managedView.isAudioPlaying = audible;
      this.emitAudioState(managedView);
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

    const setHtmlFullscreen = (active: boolean): void => {
      if (managedView.htmlFullscreen === active) return;
      managedView.htmlFullscreen = active;
      const window = this.getWindow(windowId);
      if (window && !window.isDestroyed()) {
        window.webContents.send(IPC_CHANNELS.TILE_VIEW_FULLSCREEN, { tileId: id, isFullscreen: active });
      }
    };
    webContents.on('enter-html-full-screen', () => setHtmlFullscreen(true));
    webContents.on('leave-html-full-screen', () => setHtmlFullscreen(false));
    webContents.on('did-navigate', () => setHtmlFullscreen(false));
    webContents.on('render-process-gone', () => setHtmlFullscreen(false));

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
   * Set native tile lifecycle callbacks
   */
  setTileCallbacks(callbacks: TileCallback): void {
    this.tileCallbacks = callbacks;
  }

  private getWindow(windowId: string): BrowserWindow | null {
    return this.windowGetter?.(windowId) || null;
  }

}

// Singleton instance
export const tileViewManager = new TileViewManager();
