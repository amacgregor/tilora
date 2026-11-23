const { test } = require('node:test');
const assert = require('node:assert/strict');
const { registerHooks } = require('node:module');
const { pathToFileURL } = require('node:url');
const path = require('node:path');
const { EventEmitter } = require('node:events');

const electron = { app: { isPackaged: false }, dialog: {}, ipcMain: {} };
global.mockElectron = electron;
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === 'electron') return {
      shortCircuit: true,
      url: 'data:text/javascript,export const {app,dialog,ipcMain,BrowserWindow,WebContentsView,session}=globalThis.mockElectron;',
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
const { configureSitePermissions } = require('../src/main/site-permissions.ts');
const { trusted, registerPage } = require('../src/main/trusted-ui.ts');

function profile() {
  const session = {
    registerPreloadScript() {},
    setPermissionCheckHandler(fn) { this.check = fn; },
    setPermissionRequestHandler(fn) { this.request = fn; },
  };
  configureSitePermissions(session, () => ({ isFocused: () => true }), 'tile-preload.js');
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
