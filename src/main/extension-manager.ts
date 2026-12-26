import type { EventEmitter } from 'node:events';
import { BrowserWindow, dialog, type MenuItem, MessageChannelMain, type Extension, type Session, type WebContents } from 'electron';
import type { ElectronChromeExtensions } from 'electron-chrome-extensions';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { allowedTileUrl, tileViewManager } from './tile-view-manager';
import { windowManager, type WindowContext } from './window-manager';
import { WINDOW_CONFIG } from '@shared/constants';
import { IPC_CHANNELS } from '@shared/ipc-channels';
import { downloadKeeper, KEEPER_ID } from './crx-downloader';

type Installation = { id: string; path: string };
type ProfileHost = {
  session: Session;
  root: string;
  entries: Installation[];
  ready: Promise<void>;
  adapter?: ElectronChromeExtensions;
  busy: boolean;
  popups: Map<string, BrowserWindow>;
};

function extensionPage(url: string, session: Session): boolean {
  const parsed = URL.parse(url);
  return parsed?.protocol === 'chrome-extension:' && !!session.extensions.getExtension(parsed.hostname);
}

function openTile(owner: WindowContext, url: string, active: boolean): Promise<WebContents> {
  if (!allowedTileUrl(url)) return Promise.reject(new Error('Unsupported tab URL'));
  const { port1, port2 } = new MessageChannelMain();
  const contents = owner.window.webContents;
  return new Promise((resolve, reject) => {
    const cleanup = (): void => {
      clearTimeout(timer);
      contents.off('destroyed', cancel);
      port1.close();
    };
    const cancel = (): void => { cleanup(); reject(new Error('Could not open a tile in this workspace')); };
    const timer = setTimeout(cancel, 15000);
    port1.once('message', event => {
      const id: unknown = event.data;
      const tab = typeof id === 'string' && tileViewManager.ownsView(owner.id, id) && tileViewManager.getWebContents(id);
      if (!tab) return cancel();
      cleanup();
      resolve(tab);
    });
    port1.start();
    contents.once('destroyed', cancel);
    contents.postMessage('open-in-new-tile', { url, focusNew: active }, [port2]);
  });
}

class ExtensionManager {
  private hosts = new WeakMap<Session, ProfileHost>();
  private onChange: () => void = () => {};
  private owners = new WeakMap<WebContents, WindowContext>();

  private tracked = new WeakSet<WebContents>();
  private observedWindows = new WeakMap<BrowserWindow, { count: number; detach: () => void }>();

  setMenuRefresh(callback: () => void): void { this.onChange = callback; }

  private profile(context: WindowContext): ProfileHost {
    const session = tileViewManager.getSessionForWindow(context.id);
    let host = this.hosts.get(session);
    if (!host) {
      if (!session.storagePath) throw new Error('Extensions require a persistent profile');
      host = { session, root: path.join(session.storagePath, 'Tilora Extensions'),
        entries: [], ready: Promise.resolve(), busy: false, popups: new Map() };
      this.hosts.set(session, host);
      host.ready = this.restore(host);
    }
    return host;
  }

  async prepare(windowId: string): Promise<void> {
    const owner = windowManager.getWindowById(windowId);
    if (owner) await this.profile(owner).ready;
  }

  private async restore(host: ProfileHost): Promise<void> {
    try {
      const saved: unknown = JSON.parse(await fs.readFile(path.join(host.root, 'installed.json'), 'utf8'));
      if (!Array.isArray(saved)) throw new Error('Invalid extension settings');
      for (const value of saved as Installation[]) {
        if (!value || !/^[a-p]{32}$/.test(value.id) || typeof value.path !== 'string' || !path.isAbsolute(value.path)) continue;
        if (host.entries.some(entry => (entry.id === KEEPER_ID) !== (value.id === KEEPER_ID))) {
          console.warn('Skipped mixed Keeper and unpacked extensions. Use separate profiles.');
          continue;
        }
        if (value.id === KEEPER_ID && path.dirname(value.path) !== path.join(host.root, KEEPER_ID)) continue;
        host.entries.push(value);
        try {
          await this.enableAdapter(host);
          await this.load(host, value.path, value.id);
        } catch (error) { console.warn('Could not restore extension', value.id, (error as Error).message); }
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') console.warn('Could not read installed extensions', error);
    }
    if (host.entries.length) this.onChange();
  }

  private async save(host: ProfileHost, entries: Installation[]): Promise<void> {
    await fs.mkdir(host.root, { recursive: true, mode: 0o700 });
    const tmp = path.join(host.root, randomUUID() + '.tmp');
    try {
      await fs.writeFile(tmp, JSON.stringify(entries), { flag: 'wx', mode: 0o600 });
      await fs.rename(tmp, path.join(host.root, 'installed.json'));
      host.entries = entries;
    } finally { await fs.rm(tmp, { force: true }); }
  }

  private async enableAdapter(host: ProfileHost): Promise<void> {
    if (host.adapter) return;
    const { session } = host;
    const windows = (): WindowContext[] => windowManager.getAllWindows().filter(
      context => tileViewManager.getSessionForWindow(context.id) === session);
    const { ElectronChromeExtensions } = await import('electron-chrome-extensions');
    host.adapter = new ElectronChromeExtensions({
      session,
      // Loading an extension's inline frame must not look like a new page load.
      assignTabDetails: (details: { status?: string }, tab) => {
        details.status = tab.isLoadingMainFrame() ? 'loading' : 'complete';
      },
      createTab: async (details: { windowId?: number; url?: string; active?: boolean }) => {
        const eligible = windows();
        const owner = details.windowId !== undefined
          ? eligible.find(w => w.window.id === details.windowId)
          : eligible.find(w => w.window.isFocused()) ?? eligible[0];
        if (!owner) throw new Error('No workspace window in this profile');
        const url = details.url ?? 'about:blank';
        if (extensionPage(url, session)) {
          const page = this.openPage(host, owner, url);
          this.trackTab(host.adapter!, page.webContents, owner.window);
          return [page.webContents, owner.window];
        }
        return [await openTile(owner, url, details.active !== false), owner.window];
      },
      selectTab: tab => {
        const owner = this.owners.get(tab);
        const id = tileViewManager.findTileByWebContents(tab);
        if (owner && id) { owner.window.focus(); tileViewManager.focus(id); }
        else BrowserWindow.fromWebContents(tab)?.focus();
      },
      removeTab: tab => {
        if (tab.isDestroyed()) return;
        const owner = this.owners.get(tab);
        const viewId = tileViewManager.findTileByWebContents(tab);
        if (owner && viewId) owner.window.webContents.send(IPC_CHANNELS.TILE_CONTEXT_COMMAND, { viewId, action: 'close' });
        else BrowserWindow.fromWebContents(tab)?.close();
      },
      requestPermissions: async (extension, request: { origins?: string[]; permissions?: string[] }) => {
        const focused = BrowserWindow.getFocusedWindow();
        const owner = windows().find(context => context.window === focused || context.window === focused?.getParentWindow());
        if (!owner) return false;
        const permissions = [...(request.permissions ?? []), ...(request.origins ?? [])];
        if (!permissions.length) return true;
        const result = await dialog.showMessageBox(owner.window, { type: 'question', buttons: ['Deny', 'Allow'],
          defaultId: 0, cancelId: 0, message: extension.name + ' is requesting additional access',
          detail: permissions.join('\n') });
        return result.response === 1;
      },
      removeWindow: win => { if (!win.isDestroyed()) win.close(); },
    });
    // Only extension documents/workers need the adapter's privileged preload.
    for (const script of session.getPreloadScripts()) {
      if (script.id === 'crx-mv2-preload') {
        session.unregisterPreloadScript(script.id);
        session.registerPreloadScript({ type: 'frame', filePath: path.join(__dirname, 'extension-frame-preload.js'),
          includeGlobs: ['chrome-extension://*/*'] });
        continue;
      }
      if (script.id !== 'crx-mv3-preload') continue;
      session.unregisterPreloadScript(script.id);
      session.registerPreloadScript({ ...script, matches: ['chrome-extension://*/*'] });
    }
    session.registerPreloadScript({ type: 'service-worker', filePath: path.join(__dirname, 'keeper-privacy-preload.js'),
      matches: ['chrome-extension://' + KEEPER_ID + '/*'] });
    for (const owner of windows()) {
      for (const tile of tileViewManager.getViewsForWindow(owner.id)) this.registerTile(tile.id, owner.id);
      const active = tileViewManager.getLastFocusedId(owner.id);
      if (active) this.selectTile(active);
    }
  }

  registerTile(id: string, windowId: string): void {
    const tab = tileViewManager.getWebContents(id);
    const owner = windowManager.getWindowById(windowId);
    const adapter = tab && this.hosts.get(tab.session)?.adapter;
    if (!adapter || !tab || !owner || this.owners.has(tab)) return;
    this.owners.set(tab, owner);
    this.trackTab(adapter, tab, owner.window);
  }

  private trackTab(adapter: ElectronChromeExtensions, tab: WebContents, window: BrowserWindow): void {
    if (this.tracked.has(tab)) return;
    this.tracked.add(tab);
    let observed = this.observedWindows.get(window);
    if (!observed) {
      // The adapter forgets a window when its last tab closes, but leaves its
      // window listeners attached. Retire those listeners with that tab group.
      const emitter: EventEmitter = window;
      const events = ['focus', 'resized', 'closed'] as const;
      const before = events.map(event => new Set(emitter.rawListeners(event)));
      adapter.addTab(tab, window);
      const added = events.map((event, i) => emitter.rawListeners(event).filter(fn => !before[i]!.has(fn)));
      observed = { count: 0, detach: () => {
        events.forEach((event, i) => {
          for (const fn of added[i]!) emitter.removeListener(event, fn as () => void);
        });
      } };
      this.observedWindows.set(window, observed);
    } else adapter.addTab(tab, window);
    const group = observed;
    group.count++;
    tab.once('destroyed', () => {
      if (--group.count === 0) {
        group.detach();
        this.observedWindows.delete(window);
      }
    });
  }

  selectTile(id: string): void {
    const tab = tileViewManager.getWebContents(id);
    if (tab) this.hosts.get(tab.session)?.adapter?.selectTab(tab);
  }

  private async load(host: ProfileHost, folder: string, expectedId?: string): Promise<Extension> {
    const manifest = JSON.parse(await fs.readFile(path.join(folder, 'manifest.json'), 'utf8')) as { key?: string };
    if (manifest.key) {
      const id = createHash('sha256').update(Buffer.from(manifest.key, 'base64')).digest('hex').slice(0, 32)
        .replace(/./g, n => String.fromCharCode(97 + parseInt(n, 16)));
      if (id === KEEPER_ID && (expectedId !== KEEPER_ID || path.dirname(folder) !== path.join(host.root, KEEPER_ID))) {
        throw new Error('Use Install Keeper Password Manager to install the signed version');
      }
      if (id !== expectedId && host.entries.some(entry => entry.id === id)) throw new Error('This ID is already installed');
    }
    const ext = await host.session.extensions.loadExtension(folder, { allowFileAccess: false });
    if (expectedId && ext.id !== expectedId) {
      host.session.extensions.removeExtension(ext.id);
      throw new Error('Extension ID changed');
    }
    return ext;
  }

  list(context: WindowContext): Installation[] {
    const session = tileViewManager.getSessionForWindow(context.id);
    return this.hosts.get(session)?.entries ?? [];
  }

  loaded(context: WindowContext, id: string): Extension | null {
    return tileViewManager.getSessionForWindow(context.id).extensions.getExtension(id);
  }

  isBusy(context: WindowContext): boolean { return this.profile(context).busy; }

  async install(context: WindowContext, folder?: string): Promise<Extension> {
    const host = this.profile(context);
    await host.ready;
    if (host.busy) throw new Error('An extension operation is already in progress');
    host.busy = true;
    this.onChange();
    try {
      if (host.entries.some(entry => (entry.id === KEEPER_ID) === !!folder)) {
        throw new Error('Use a separate profile for Keeper and unpacked extensions');
      }
      const target = folder ?? await downloadKeeper(host.root);
      await this.enableAdapter(host);
      const previous = folder ? host.entries.find(e => e.path === folder) : host.entries.find(e => e.id === KEEPER_ID);
      if (!folder && previous && path.basename(target).localeCompare(path.basename(previous.path), 'en', { numeric: true }) < 0) {
        throw new Error('The store returned an older Keeper version');
      }
      if (previous?.path === target) {
        const loaded = host.session.extensions.getExtension(previous.id);
        if (loaded) return loaded;
      }
      if (previous && host.session.extensions.getExtension(previous.id)) host.session.extensions.removeExtension(previous.id);
      let ext: Extension | undefined;
      try {
        ext = await this.load(host, target, folder ? previous?.id : KEEPER_ID);
        const entries = host.entries.filter(e => e.id !== ext?.id);
        await this.save(host, [...entries, { id: ext.id, path: target }]);
        if (!folder && previous && previous.path !== target) {
          await fs.rm(previous.path, { recursive: true, force: true }).catch(() => {});
        }
        return ext;
      } catch (error) {
        if (ext) host.session.extensions.removeExtension(ext.id);
        if (previous) await this.load(host, previous.path, previous.id);
        throw error;
      }
    } finally { host.busy = false; this.onChange(); }
  }

  async remove(context: WindowContext, id: string): Promise<void> {
    const host = this.profile(context);
    await host.ready;
    if (host.busy) throw new Error('An extension operation is already in progress');
    host.busy = true;
    try {
      await this.save(host, host.entries.filter(e => e.id !== id));
      for (const popup of host.popups.values()) if (URL.parse(popup.webContents.getURL())?.hostname === id) popup.close();
      if (host.session.extensions.getExtension(id)) host.session.extensions.removeExtension(id);
      if (id === KEEPER_ID) await fs.rm(path.join(host.root, KEEPER_ID), { recursive: true, force: true });
    } finally { host.busy = false; this.onChange(); }
  }

  launchPage(ext: Extension): { path: string; transient: boolean } | undefined {
    const manifest = ext.manifest as { action?: { default_popup?: string }; browser_action?: { default_popup?: string };
      options_ui?: { page?: string }; options_page?: string };
    const popup = manifest.action?.default_popup ?? manifest.browser_action?.default_popup;
    if (typeof popup === 'string' && popup) return { path: popup, transient: true };
    const options = manifest.options_ui?.page ?? manifest.options_page;
    if (typeof options === 'string' && options) return { path: options, transient: false };
    return undefined;
  }

  open(context: WindowContext, ext: Extension): void {
    const page = this.launchPage(ext);
    if (!page) throw new Error('This extension has no popup or options page');
    const url = new URL(page.path, ext.url);
    if (url.protocol !== 'chrome-extension:' || url.hostname !== ext.id) throw new Error('Invalid extension page');
    this.openPage(this.profile(context), context, url.href, page.transient);
  }

  private openPage(host: ProfileHost, owner: WindowContext, url: string, transient = false): BrowserWindow {
    const key = owner.id + (transient ? '/action' : '/page') + '/' + url;
    const current = host.popups.get(key);
    if (current && !current.isDestroyed()) { current.focus(); return current; }
    const bounds = owner.window.getContentBounds();
    const width = Math.min(430, bounds.width);
    const top = WINDOW_CONFIG.toolbarHeight;
    const page = new BrowserWindow({ parent: owner.window, width: 430, height: 620,
      ...(transient ? { width, height: Math.min(620, Math.max(1, bounds.height - top)), x: bounds.x + bounds.width - width, y: bounds.y + top,
        frame: false, resizable: false, skipTaskbar: true } : {}),
      autoHideMenuBar: true, show: false,
      webPreferences: { session: host.session, sandbox: true, nodeIntegration: false, contextIsolation: true } });
    page.removeMenu();
    host.popups.set(key, page);
    page.once('closed', () => host.popups.delete(key));
    const route = (target: string): void => {
      if (URL.parse(target)?.hostname === new URL(url).hostname && extensionPage(target, host.session)) this.openPage(host, owner, target);
      else if (allowedTileUrl(target)) void openTile(owner, target, true).catch(console.warn);
    };
    page.webContents.setWindowOpenHandler(({ url: target }) => { route(target); return { action: 'deny' }; });
    const navigate = (event: Electron.Event<{ url: string }>): void => {
      const target = URL.parse(event.url);
      if (target?.protocol === 'chrome-extension:' && target.hostname === new URL(url).hostname) return;
      event.preventDefault();
      if (allowedTileUrl(event.url)) route(event.url);
    };
    page.webContents.on('will-navigate', navigate);
    page.webContents.on('will-redirect', (event) => { if (event.isMainFrame) navigate(event); });
    if (transient) {
      page.once('blur', () => { if (!page.isDestroyed()) page.close(); });
      page.webContents.on('before-input-event', (event, input) => {
        if (input.type === 'keyDown' && input.key === 'Escape' && !input.isComposing) {
          event.preventDefault();
          page.close();
        }
      });
    }
    page.once('ready-to-show', () => page.show());
    void page.loadURL(url).catch(error => { if (!page.isDestroyed()) page.close(); console.warn('Extension page failed to open', error); });
    return page;
  }

  contextItems(contents: WebContents, params: Electron.ContextMenuParams): MenuItem[] {
    return this.hosts.get(contents.session)?.adapter?.getContextMenuItems(contents, params) ?? [];
  }
}

export const extensionManager = new ExtensionManager();
