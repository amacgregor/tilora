const { test } = require('node:test');
const assert = require('node:assert/strict');
const { registerHooks } = require('node:module');
const { pathToFileURL } = require('node:url');
const path = require('node:path');
const { EventEmitter } = require('node:events');

const electron = { app: { isPackaged: false }, contextBridge: {}, dialog: {}, ipcMain: {} };
global.mockElectron = electron;
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === 'electron') return {
      shortCircuit: true,
      url: 'data:text/javascript,export const {app,contextBridge,dialog,ipcMain,BrowserWindow,WebContentsView,session,screen,nativeTheme,systemPreferences}=globalThis.mockElectron;',
    };
    if (specifier.startsWith('@shared/')) {
      return { shortCircuit: true, url: pathToFileURL(path.resolve(__dirname, '../src/shared', specifier.slice(8) + '.ts')).href };
    }
    if (context.parentURL?.endsWith('.ts') && specifier.startsWith('.') && !path.extname(specifier)) {
      return next(specifier + '.ts', context);
    }
    return next(specifier, context);
  },
  load(url, context, next) {
    return next(url, url.endsWith('.ts') ? { ...context, format: 'module-typescript' } : context);
  },
});
const { configureSitePermissions, setH264, prefersH264 } = require('../src/main/site-permissions.ts');
const { trusted, registerPage } = require('../src/main/trusted-ui.ts');

function profile() {
  const preloads = [];
  const session = {
    preloads,
    registerPreloadScript({ filePath }) { preloads.push(path.basename(filePath)); },
    unregisterPreloadScript() { preloads.splice(preloads.indexOf('youtube-h264-preload.js'), 1); },
    setPermissionCheckHandler(fn) { this.check = fn; },
    setPermissionRequestHandler(fn) { this.request = fn; },
  };
  configureSitePermissions(session, () => ({ isFocused: () => true }), 'dist/main');
  return session;
}

test('permission decisions belong to the profile, HTTPS origin and requested capability', async () => {
  const first = profile(), second = profile();
  const url = 'https://example.test';
  const contents = { isDestroyed: () => false, getURL: () => url, isFocused: () => true };
  const details = { isMainFrame: true, requestingUrl: url, mediaTypes: ['audio'] };
  const check = { isMainFrame: true, mediaType: 'audio' };
  let prompts = 0;
  electron.dialog.showMessageBox = async () => { prompts++; return { response: 1 }; };
  assert.equal(first.check(contents, 'media', url, check), false);
  const allowed = await new Promise(resolve => first.request(contents, 'media', resolve, details));
  assert.equal(allowed, true);
  assert.equal(first.check(contents, 'media', url, check), true);
  assert.equal(first.check(contents, 'media', url, { ...check, mediaType: 'video' }), false);
  assert.equal(first.check(contents, 'media', 'https://other.test', check), false);
  assert.equal(second.check(contents, 'media', url, check), false);
  assert.equal(await new Promise(resolve => first.request(contents, 'usb', resolve, details)), false);
  assert.equal(prompts, 1);
});

test('HTTP players can request tile fullscreen with a profile- and origin-specific decision', async () => {
  const session = profile();
  const url = 'http://media.test:8096';
  const contents = { isDestroyed: () => false, getURL: () => url + '/web/', isFocused: () => true };
  const details = { isMainFrame: true, requestingUrl: url + '/web/', mediaTypes: ['audio'] };
  const request = (permission, overrides = {}) => new Promise(resolve =>
    session.request(contents, permission, resolve, { ...details, ...overrides }));
  let prompts = 0;
  electron.dialog.showMessageBox = async () => { prompts++; return { response: 1 }; };
  assert.equal(session.check(contents, 'fullscreen', url, details), false);
  assert.equal(await request('fullscreen', { isMainFrame: false }), false);
  assert.equal(await request('fullscreen', { requestingUrl: 'http://media.test:8097/web/' }), false);
  for (const permission of ['media', 'clipboard-read', 'automatic-fullscreen']) {
    assert.equal(await request(permission), false);
  }
  assert.equal(prompts, 0);
  assert.equal(await request('fullscreen'), true);
  assert.equal(await request('fullscreen'), true);
  assert.equal(prompts, 1);
  assert.equal(session.check(contents, 'fullscreen', url, details), true);
  assert.equal(profile().check(contents, 'fullscreen', url, details), false);
});

test('IPC identifies the registered window, main frame, role and local document', () => {
  const file = path.resolve('dist/renderer/index.html');
  const contents = Object.assign(new EventEmitter(), {
    mainFrame: { url: pathToFileURL(file).href }, setWindowOpenHandler() {},
  });
  registerPage({ webContents: contents }, 'workspace', file);
  const event = { sender: contents, senderFrame: contents.mainFrame };
  assert.equal(trusted(event, ['workspace']), true);
  assert.equal(trusted(event, ['selector']), false);
  assert.equal(trusted({ ...event, senderFrame: { url: contents.mainFrame.url } }, ['workspace']), false);
  contents.mainFrame.url = 'https://example.test';
  assert.equal(trusted(event, ['workspace']), false);
});

test('a native tile belongs to exactly one managed window', () => {
  const { TileViewManager } = require('../src/main/tile-view-manager.ts');
  const manager = new TileViewManager();
  manager.views.set('view', { windowId: 'first-window' });
  assert.equal(manager.ownsView('first-window', 'view'), true);
  assert.equal(manager.ownsView('second-window', 'view'), false);
  assert.equal(manager.ownsView(null, 'view'), false);
  assert.equal(manager.ownsView('first-window', 'closed-view'), false);
});

test('playback diagnostics are opt-in and discard arbitrary media metadata', async t => {
  const { observeTileMedia } = require('../src/main/media-diagnostics.ts');
  const original = process.env.TILORA_MEDIA_DIAGNOSTICS;
  t.after(() => {
    if (original === undefined) delete process.env.TILORA_MEDIA_DIAGNOSTICS;
    else process.env.TILORA_MEDIA_DIAGNOSTICS = original;
    electron.app.isPackaged = false;
  });
  const output = [];
  t.mock.method(console, 'info', line => output.push(line));
  let attached = false, attaches = 0;
  const client = Object.assign(new EventEmitter(), {
    attach() { attached = true; attaches++; }, isAttached: () => attached,
    async sendCommand(method) { assert.equal(method, 'Media.enable'); },
  });
  const contents = Object.assign(new EventEmitter(), { debugger: client, isDevToolsOpened: () => false });
  delete process.env.TILORA_MEDIA_DIAGNOSTICS;
  observeTileMedia('tile', contents);
  process.env.TILORA_MEDIA_DIAGNOSTICS = '1';
  electron.app.isPackaged = true;
  observeTileMedia('tile', contents);
  assert.equal(attaches, 0);
  electron.app.isPackaged = false;
  observeTileMedia('tile', contents);
  assert.equal(attaches, 1);
  client.emit('message', {}, 'Media.playerPropertiesChanged', { playerId: 'player', properties: [
    { name: 'kVideoTracks', value: '[{"codec":"h264","label":"private-title"}]' },
    { name: 'kIsPlatformVideoDecoder', value: 'true' },
    { name: 'kFrameUrl', value: 'https://private.example/' },
  ] });
  assert.deepEqual(JSON.parse(output[0].slice('[tilora-media] '.length)).properties,
    { kVideoTracks: ['h264'], kIsPlatformVideoDecoder: true });
  assert.doesNotMatch(output.join(''), /private/);
  client.emit('detach');
  assert.equal(client.listenerCount('message'), 0);
  assert.equal(contents.listenerCount('did-navigate'), 0);
});

test('YouTube codec preference updates existing and future profiles once', t => {
  const original = prefersH264();
  t.after(() => setH264(original));
  setH264(false);
  const session = profile();
  assert.ok(!session.preloads.includes('youtube-h264-preload.js'));
  setH264(true);
  setH264(true);
  assert.equal(session.preloads.filter(name => name === 'youtube-h264-preload.js').length, 1);
  assert.ok(profile().preloads.includes('youtube-h264-preload.js'));
  setH264(false);
  assert.ok(!session.preloads.includes('youtube-h264-preload.js'));
});

test('YouTube codec preference filters video queries only when H.264 is available', () => {
  const { configureYouTubePlayback } = require('../src/main/youtube-h264-preload.ts');
  const { runInNewContext } = require('node:vm');
  const avc = 'video/mp4; codecs="avc1.42E01E"';
  let supportsH264 = true;
  const nativeSupport = type => type === avc ? supportsH264 : type !== 'video/unknown';
  const MediaSource = { isTypeSupported: nativeSupport };
  electron.contextBridge.executeInMainWorld = ({ func }) =>
    runInNewContext('(' + func.toString() + ')()', { MediaSource, window: { MediaSource } });
  for (const origin of ['https://music.youtube.com', 'http://www.youtube.com', 'https://www.youtube.com.example']) {
    configureYouTubePlayback(origin);
    assert.equal(MediaSource.isTypeSupported, nativeSupport);
  }
  supportsH264 = false;
  configureYouTubePlayback('https://www.youtube.com');
  assert.equal(MediaSource.isTypeSupported, nativeSupport);
  supportsH264 = true;
  configureYouTubePlayback('https://www.youtube.com');
  for (const type of ['video/mp4; codecs="av01.0.08M.08"', 'video/webm; codecs=vp9',
    'Video/webm; CODECS = "opus, vp09.00.10.08"', 'video/webm; codecs="vp8"']) {
    assert.equal(MediaSource.isTypeSupported(type), false, type);
  }
  for (const type of [avc, 'audio/webm; codecs="opus"', 'video/mp4', 'video/unknown',
    'video/mp4; name="vp9"; codecs="avc1.640028"']) {
    assert.equal(MediaSource.isTypeSupported(type), nativeSupport(type), type);
  }
});

test('Shorts auto-scroll follows the active video once and releases its loop setting', t => {
  const { enableShortsAutoScroll } = require('../src/main/shorts-playback.ts');
  const route = { pathname: '/shorts/first' };
  const listeners = new Map();
  let moves = 0;
  let available = false;
  const button = { click: () => moves++, getClientRects: () => [{}] };
  let scroller = null;
  const feed = { querySelector: selector => selector === '#shorts-container' ? scroller : available ? button : null };
  const video = Object.assign(new EventTarget(), { loop: true, ended: false, closest: () => feed });
  let attached = false;
  const document = {
    hidden: false, querySelector: () => attached ? video : null,
    removeEventListener(name) { listeners.delete(name); },
    addEventListener(name, fn, { signal }) {
      listeners.set(name, fn);
      signal.addEventListener('abort', () => listeners.delete(name));
    },
  };
  const mocks = { document, window: new EventTarget(), location: route,
    MutationObserver: class { observe() {} disconnect() {} } };
  for (const [key, value] of Object.entries(mocks)) {
    const original = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { value, configurable: true });
    t.after(() => { if (original) Object.defineProperty(globalThis, key, original); else delete globalThis[key]; });
  }

  const disable = enableShortsAutoScroll();
  attached = true;
  listeners.get('timeupdate')();
  assert.equal(listeners.has('timeupdate'), false, 'stop searching when the late player is attached');
  assert.equal(video.loop, true, 'keep looping when there is no next control');
  available = true;
  video.dispatchEvent(new Event('timeupdate'));
  assert.equal(video.loop, false);
  const ended = listeners.get('ended');
  ended({ isTrusted: true, target: video });
  video.ended = true;
  ended({ isTrusted: true, target: {} });
  ended({ isTrusted: false, target: video });
  assert.equal(moves, 0);
  ended({ isTrusted: true, target: video });
  ended({ isTrusted: true, target: video });
  assert.equal(moves, 1);
  route.pathname = '/shorts/second';
  listeners.get('yt-navigate-finish')();
  ended({ isTrusted: true, target: video });
  assert.equal(moves, 2);
  route.pathname = '/watch';
  listeners.get('yt-navigate-finish')();
  assert.equal(video.loop, true);
  ended({ isTrusted: true, target: video });
  assert.equal(moves, 2);
  route.pathname = '/shorts/third';
  button.getClientRects = () => [];
  let scrolls = 0;
  scroller = { clientHeight: 1159, scrollHeight: 2318, scrollTop: 0,
    scrollBy({ top }) { assert.equal(top, this.clientHeight); this.scrollTop += top; scrolls++; } };
  listeners.get('playing')();
  assert.equal(video.loop, false, 'narrow feed has another viewport of Shorts');
  ended({ isTrusted: true, target: video });
  ended({ isTrusted: true, target: video });
  assert.equal(scrolls, 1);
  assert.equal(moves, 2, 'the hidden button was never clicked');
  route.pathname = '/shorts/last';
  listeners.get('yt-navigate-finish')();
  assert.equal(video.loop, true, 'keep the last Short looping when there is nowhere to scroll');
  disable();
  assert.equal(video.loop, true);
  assert.equal(listeners.size, 0);
});

test('pane colors come from the colors section and accept a per-pane override', () => {
  const { palettePaneColor } = require('../src/main/pane-theme.ts');
  const accent = '[colors]\naccent = #C8AB7C\n';
  assert.equal(palettePaneColor(accent + '[fonts]\naccent = #000000'), '#c8ab7c');
  assert.equal(palettePaneColor(accent + 'pane-focus = #1234ab ; local override'), '#1234ab');
  assert.equal(palettePaneColor(accent + 'pane-focus = none'), 'transparent');
  assert.equal(palettePaneColor(accent + 'pane-focus = invalid'), '#c8ab7c');
  assert.equal(palettePaneColor('[fonts]\naccent = #c8ab7c'), undefined);
});

test('borderless player layout changes only the native tile bounds', () => {
  const { TileViewManager } = require('../src/main/tile-view-manager.ts');
  const manager = new TileViewManager();
  const rectangles = [];
  const tile = { view: { setBounds: rect => rectangles.push(rect) }, htmlFullscreen: false };
  manager.views.set('video', tile);
  manager.setWindowGetter(() => assert.fail('player layout must not change the desktop window'));
  const area = { x: 0, y: 0, width: 800, height: 600 };
  manager.setBounds('video', area, true);
  const toolbarHeight = rectangles.at(-1).y;
  assert(toolbarHeight > 0);
  tile.htmlFullscreen = true;
  manager.setBounds('video', area, true);
  assert.deepEqual(rectangles.at(-1), area);
  manager.setBounds('video', { ...area, width: 900 }, true);
  tile.htmlFullscreen = false;
  manager.setBounds('video', area);
  assert.equal(rectangles.at(-1).y, toolbarHeight);
});

test('cached grants cannot be used by a background tile', async () => {
  const session = profile();
  const url = 'https://example.test';
  let focused = true;
  const contents = { isDestroyed: () => false, getURL: () => url, isFocused: () => focused };
  const details = { requestingUrl: url, isMainFrame: true };
  electron.dialog.showMessageBox = async () => ({ response: 1 });
  const request = () => new Promise(resolve => session.request(contents, 'clipboard-read', resolve, details));
  assert.equal(await request(), true);
  focused = false;
  assert.equal(await request(), false);
  assert.equal(session.check(contents, 'clipboard-read', url, details), false);
});

test('cancel preserves the session, restore reopens it, and only discard deletes it', async t => {
  const fs = require('node:fs');
  const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'tilora-session-'));
  t.after(() => fs.rmSync(root, { recursive: true }));
  electron.app.getPath = () => root;
  const { initializeWindows } = require('../src/main/session-start.ts');
  const { loadAppState, getAllWindowIds, saveAppState } = require('../src/main/persistence.ts');
  const saved = loadAppState();
  const state = path.join(root, 'tilora-state-' + saved.windowId + '.json');
  const calls = [];
  const manager = { createWindow: () => calls.push('new'), restoreAllWindows: () => { calls.push('restore'); return 0; } };
  electron.app.quit = () => calls.push('quit');
  electron.dialog.showMessageBox = async options => ({ response: options.cancelId });
  await initializeWindows(manager);
  assert.deepEqual(calls, ['quit']);
  assert.deepEqual(getAllWindowIds(), [saved.windowId]);
  assert.ok(fs.existsSync(state));
  electron.dialog.showMessageBox = async () => ({ response: 0 });
  await initializeWindows(manager);
  assert.deepEqual(calls, ['quit', 'restore']);
  assert.ok(fs.existsSync(state));
  electron.dialog.showMessageBox = async () => ({ response: 1 });
  await initializeWindows(manager);
  assert.deepEqual(calls, ['quit', 'restore', 'new']);
  assert.ok(!fs.existsSync(state));

  const { ProfileManager } = require('../src/main/profile-manager.ts');
  const { WindowManager } = require('../src/main/window-manager.ts');
  const windows = new WindowManager();
  const orphan = loadAppState();
  await saveAppState({ ...orphan, profileId: 'absent' });
  assert.throws(() => windows.createWindow(orphan.windowId), /profile is unavailable/);
  assert.equal(loadAppState(orphan.windowId).profileId, 'absent');
  const profiles = new ProfileManager();
  assert.throws(() => profiles.createProfile('   '));
  assert.throws(() => profiles.createProfile('A'.repeat(81)));
  const work = profiles.createProfile(' Work ', '#112233');
  assert.equal(work.name, 'Work');
  assert.throws(() => profiles.updateProfile(work.id, { name: 'changed', color: 'red' }));
  assert.equal(profiles.getProfile(work.id).name, 'Work');
  const file = path.join(root, 'tilora-profiles.json');
  if (process.platform !== 'win32') assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  const folder = path.join(root, 'Partitions', 'tilora-profile-' + work.id);
  fs.mkdirSync(folder, { recursive: true });
  const other = loadAppState();
  const owned = loadAppState();
  await saveAppState({ ...owned, profileId: work.id });
  assert.equal(profiles.deleteProfile('default'), false);
  assert.equal(profiles.deleteProfile(work.id), true);
  assert.ok(fs.existsSync(folder));
  assert.equal(new ProfileManager().getProfile(work.id), null);
  assert.ok(!fs.existsSync(folder));
  assert.deepEqual(getAllWindowIds(), [orphan.windowId, other.windowId]);
  fs.writeFileSync(file, '{');
  assert.throws(() => new ProfileManager());
  assert.equal(fs.readFileSync(file, 'utf8'), '{');
});
