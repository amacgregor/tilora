const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { registerHooks } = require('node:module');
const { pathToFileURL } = require('node:url');

// Node's TypeScript loader needs the same aliases and extension resolution as Webpack.
registerHooks({
  resolve(specifier, context, next) {
    if (specifier.endsWith('.css')) return { shortCircuit: true, url: 'data:text/javascript,export {}' };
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
const { TileManager } = require('../src/renderer/layout/tile-manager.ts');
const { createDefaultWorkspace } = require('../src/shared/workspace.ts');

function fixture() {
  let width = 800;
  let serial = 0;
  const captures = [];
  const focusRequests = [];
  const nodes = new Set();
  const events = {};
  const created = [];
  const destroyed = [];
  const moved = [];
  const noop = () => {};
  const tiles = new Proxy({
    async create(url) { created.push(url); return { success: true, tileId: 'view-' + ++serial }; },
    async destroy(id) { destroyed.push(id); },
    async setBounds(updates) { moved.push(...updates); },
    async focus(id) { focusRequests.push(id); },
    capture() { return new Promise(resolve => captures.push(resolve)); },
  }, { get(target, key) { return target[key] ?? (fn => { events[key] = fn; return noop; }); } });
  global.window = { addEventListener: noop, removeEventListener: noop,
    tilora: { tiles, onOpenInNewTile: noop } };
  global.document = { createElement() { const node = { style: {}, dataset: {}, appendChild: noop,
    addEventListener: noop, remove: () => nodes.delete(node) }; return node; } };
  const container = { toggleAttribute: noop, removeAttribute: noop, getBoundingClientRect: () => ({ width, height: 600 }), appendChild(node) { nodes.add(node); } };
  const manager = new TileManager(container);
  return { manager, events, focusRequests, created, destroyed, captures, moved, nodes, resize(w) { width = w; } };
}

function workspace() {
  const w = createDefaultWorkspace('Two tiles');
  w.layout = { id: 'split', type: 'split', direction: 'vertical', ratio: 0.5,
    first: w.layout, second: { id: 'second', type: 'leaf', tileId: 'second' } };
  w.tiles.push({ id: 'second', url: 'https://second.example', title: 'Second' });
  return w;
}
const tick = () => new Promise(resolve => setImmediate(resolve));

test('the focus outline follows a split and disappears when the remaining tile fills the window', async () => {
  const f = fixture(), w = workspace();
  await f.manager.restore(w);
  const outline = [...f.nodes].find(node => node.className === 'pane-focus-indicator');
  assert.equal(outline.hidden, false);
  assert.equal(outline.style.left, '0px');
  const midpoint = outline.style.width;
  f.manager.focusTile('second');
  assert.equal(outline.style.left, midpoint);
  await f.manager.closeTile('second');
  assert.equal(outline.hidden, true);
  assert.equal(f.moved.at(-1).bounds.x, 0);
  assert.equal(f.moved.at(-1).bounds.y, 0);
});

test('focused tile reports its committed URL using its stable layout ID', async () => {
  const f = fixture(), w = workspace();
  await f.manager.restore(w);
  const proxy = f.manager.getFocusedTile();
  assert.equal(proxy.id, w.focusedTileId);
  assert.equal(f.manager.getCurrentUrl(), '');
  f.events.onNavigationState({ tileId: proxy.viewId, url: 'https://new.example', title: 'New', isLoading: false });
  assert.equal(f.manager.getCurrentUrl(), 'https://new.example');
  const before = f.moved.length;
  f.manager.updateLayout();
  assert.equal(f.moved.length, before);
});

test('context commands use the source view even after focus changes and ignore retired views', async () => {
  const f = fixture(), w = workspace();
  await f.manager.restore(w);
  const origin = f.manager.getFocusedTile();
  f.manager.focusTile('second');
  f.events.onContextCommand({ viewId: origin.viewId, action: 'open-link', url: 'https://link.example' });
  await tick();
  const layout = f.manager.serialize(w.id, w.name).layout;
  assert.equal(layout.first.first.tileId, origin.id);
  assert.equal(layout.second.tileId, 'second');
  assert.equal(f.created.at(-1), 'https://link.example');

  const next = createDefaultWorkspace('Other');
  await f.manager.restore(next);
  const created = f.created.length;
  f.events.onContextCommand({ viewId: origin.viewId, action: 'split-vertical' });
  await tick();
  assert.equal(f.created.length, created);
  assert.equal(f.manager.getFocusedTile().id, next.focusedTileId);
});

test('tile arrangement exposes only movements the focused dividers can make', () => {
  const { availableResizeDirections, adjustSplitInDirection } = require('../src/renderer/layout/bsp.ts');
  const leaf = tileId => ({ type: 'leaf', id: tileId, tileId });
  const row = { id: 'row', type: 'split', direction: 'vertical', ratio: 0.9, first: leaf('a'), second: leaf('b') };
  const layout = { id: 'column', type: 'split', direction: 'horizontal', ratio: 0.1, first: row, second: leaf('c') };
  for (const [id, available] of [['a', ['left', 'down']], ['b', ['left', 'down']], ['c', ['down']]]) {
    assert.deepEqual(availableResizeDirections(layout, id), available);
    for (const direction of ['left', 'right', 'up', 'down']) {
      assert.equal(adjustSplitInDirection(layout, id, direction, 0.05) !== layout, available.includes(direction));
    }
  }
  const inner = { ...row, id: 'inner', ratio: 0.5, first: leaf('d'), second: leaf('e') };
  const resized = adjustSplitInDirection({ ...row, second: inner }, 'e', 'right', 0.05);
  assert.equal(resized.ratio, 0.9);
  assert.equal(resized.second.ratio, 0.55);
  assert.deepEqual(availableResizeDirections(leaf('solo'), 'solo'), []);
});

test('repeated small layouts capture once and clean up the single placeholder', async () => {
  const f = fixture();
  await f.manager.restore(workspace());
  f.resize(300);
  for (let i = 0; i < 10; i++) f.manager.updateLayout();
  assert.equal(f.captures.length, 1);
  f.captures[0]({ dataUrl: '' });
  await tick();
  assert.equal(f.destroyed.length, 1);
  assert.equal(f.manager.isTileSleeping('second'), true);
  assert.equal([...f.nodes].filter(node => node.className === 'sleeping-tile').length, 1);
  await f.manager.restore(createDefaultWorkspace('Next'));
  assert.equal([...f.nodes].filter(node => node.className === 'sleeping-tile').length, 0);
});

test('a completed screenshot cannot discard a tile that grew or switched workspaces', async () => {
  const f = fixture();
  await f.manager.restore(workspace());
  f.resize(300); f.manager.updateLayout();
  f.resize(800); f.manager.updateLayout();
  f.captures[0]({ dataUrl: '' });
  await tick();
  assert.equal(f.destroyed.length, 0);
  f.resize(300); f.manager.updateLayout();
  await f.manager.restore(createDefaultWorkspace('Next'));
  f.captures[1]({ dataUrl: '' });
  await tick();
  assert.equal(f.manager.isTileSleeping('second'), false);
});

test('restore starts the focused page and leaves undersized tiles asleep', async () => {
  const f = fixture(), w = workspace();
  f.resize(300);
  await f.manager.restore(w);
  assert.deepEqual(f.created, [w.tiles[0].url]);
  assert.equal(f.captures.length, 0);
  assert.equal(f.manager.isTileSleeping('second'), true);
  assert.deepEqual(f.manager.serialize(w.id, w.name).tiles.map(tile => tile.url), w.tiles.map(tile => tile.url));
});

test('workspace audio commands update sleeping tiles and a wake already in progress', async t => {
  const f = fixture(), w = workspace();
  f.resize(300);
  await f.manager.restore(w);
  const savedMute = () => f.manager.serialize(w.id, w.name).tiles.find(tile => tile.id === 'second').isMuted;
  await f.manager.muteAllExceptFocused();
  assert.equal(savedMute(), true);
  await f.manager.unmuteAll();
  assert.equal(savedMute(), false);

  let finishCreate;
  const nativeMutes = [];
  window.tilora.tiles.create = () => new Promise(resolve => { finishCreate = resolve; });
  window.tilora.tiles.setMuted = async (id, muted) => { nativeMutes.push([id, muted]); };
  t.mock.method(f.manager, 'onResize', () => {});
  f.resize(800);
  f.manager.updateLayout();
  await f.manager.muteAllExceptFocused();
  finishCreate({ success: true, tileId: 'waking' });
  await tick();
  assert.deepEqual(nativeMutes, [['waking', true]]);
  assert.equal(savedMute(), true);
});

test('rapid workspace switches persist complete snapshots under their original IDs', async () => {
  const f = fixture();
  document.addEventListener = () => {};
  const { TiloraApp } = require('../src/renderer/index.ts');
  const first = createDefaultWorkspace('A'), second = createDefaultWorkspace('B');
  first.tiles[0].url = 'https://first.example';
  second.tiles[0].url = 'https://second.example';
  await f.manager.restore(first);
  const persisted = new Map();
  window.tilora.saveWorkspaces = async ({ workspaces }) => {
    for (const w of workspaces) persisted.set(w.id, structuredClone(w));
    return true;
  };
  const app = Object.assign(Object.create(TiloraApp.prototype), {
    appState: { workspaces: [first, second], activeWorkspaceId: first.id },
    activeWorkspaceIndex: 0, switchGeneration: 0, switching: false,
    tileManager: f.manager, urlBar: {}, updateWorkspaceButton() {}, updateNavButtons() {}, scheduleSave() {},
  });
  app.switchWorkspace(1);
  app.switchWorkspace(0);
  await tick();
  assert.equal(persisted.get(first.id).tiles[0].url, first.tiles[0].url);
  assert.equal(persisted.get(second.id).tiles[0].url, second.tiles[0].url);
  assert.equal(app.switching, false);
  assert.equal(f.manager.serialize(first.id, first.name).tiles[0].url, first.tiles[0].url);
});

test('native focus updates selection once without sending another native focus request', async () => {
  const f = fixture(), w = workspace();
  await f.manager.restore(w);
  assert.deepEqual(f.focusRequests, ['view-1']);
  f.events.onFocused({ tileId: 'view-2' });
  assert.equal(f.manager.getFocusedTile().id, 'second');
  assert.deepEqual(f.focusRequests, ['view-1']);
  f.manager.focusTile(w.focusedTileId);
  assert.deepEqual(f.focusRequests, ['view-1', 'view-1']);
});

test('address edits survive same-page navigation and reconcile on Escape or blur', () => {
  fixture();
  document.addEventListener = () => {};
  const { TiloraApp } = require('../src/renderer/index.ts');
  const input = Object.assign(new EventTarget(), { value: '', select() {} });
  const button = new EventTarget();
  document.getElementById = () => button;
  let committed = 'https://example.test/watch/one';
  const app = Object.assign(Object.create(TiloraApp.prototype), {
    urlBar: input, workspaceName: new EventTarget(), btnWorkspace: button, btnBack: button, btnForward: button, btnReload: button, btnMute: button,
    btnSplitV: button, btnSplitH: button, editingAddress: false, scheduleSave() {}, updateNavButtons() {},
    tileManager: { getFocusedTile: () => ({ id: 'selected' }), getCurrentUrl: () => committed },
  });
  app.setupEventListeners();
  app.onUrlChanged('selected');
  assert.equal(input.value, committed);
  input.value = 'my search';
  input.dispatchEvent(new Event('input'));
  committed = 'https://example.test/watch/two';
  app.onUrlChanged('selected');
  assert.equal(input.value, 'my search');
  input.dispatchEvent(Object.assign(new Event('keydown'), { key: 'Escape' }));
  assert.equal(input.value, committed);
  input.value = 'abandoned draft';
  input.dispatchEvent(new Event('input'));
  input.dispatchEvent(new Event('blur'));
  assert.equal(input.value, committed);
});

test('zoom preserves the split, mute state, and live views across resize and stale focus events', async () => {
  const f = fixture(), w = workspace();
  w.tiles[0].isMuted = true;
  await f.manager.restore(w);
  f.manager.toggleZoom();
  const view = f.manager.getFocusedTile().viewId;
  assert.deepEqual(f.moved.findLast(update => update.id === view).bounds, { x: 0, y: 0, width: 800, height: 600 });
  assert.equal(f.moved.at(-1).visible, false);
  f.events.onFocused({ tileId: f.moved.at(-1).id });
  assert.equal(f.manager.getFocusedTile().viewId, view);
  assert.equal(f.manager.isFocusedTileMuted(), true);
  f.resize(300); f.manager.updateLayout();
  assert.equal(f.captures.length, 0);
  assert.equal(f.manager.focusDirection('right'), false);
  f.resize(1000); f.manager.toggleZoom();
  assert.equal(f.moved.at(-1).visible, true);
  assert.equal(f.manager.serialize(w.id, w.name).layout, w.layout);
  assert.equal(f.created.length, 2);
  assert.equal(f.destroyed.length, 0);
});

test('reopen uses workspace-local history and restores nested splits in reverse close order', async () => {
  const f = fixture(), w = workspace();
  w.layout.ratio = 0.58;
  await f.manager.restore(w);
  await f.manager.openInNewTile('https://third.example', true, 'horizontal', 'second');
  const third = f.manager.getFocusedTile().id;
  const before = f.manager.serialize(w.id, w.name).layout;
  await f.manager.closeTile('second');
  assert.equal(await f.manager.closeTile(third), true);
  const single = f.manager.serialize(w.id, w.name);
  await f.manager.restore(createDefaultWorkspace('Other'));
  assert.equal(await f.manager.reopenClosedTile(), false);
  await f.manager.restore(single);
  assert.equal(await f.manager.reopenClosedTile(), true);
  assert.equal(f.manager.getFocusedTile().id, third);
  assert.equal(await f.manager.reopenClosedTile(), true);
  assert.equal(f.manager.getFocusedTile().id, 'second');
  assert.deepEqual(f.manager.serialize(w.id, w.name).layout, before);
  assert.equal(f.manager.getMenuState(true).canReopen, false);
});

test('failed and superseded reopen attempts preserve history and release stray views', async () => {
  const f = fixture(), w = workspace();
  await f.manager.restore(w);
  await f.manager.closeTile('second');
  const snapshot = f.manager.serialize(w.id, w.name);
  const create = window.tilora.tiles.create;
  window.tilora.tiles.create = async () => ({ success: false, error: 'simulated failure' });
  assert.equal(await f.manager.reopenClosedTile(), false);
  let finish;
  window.tilora.tiles.create = () => new Promise(resolve => { finish = resolve; });
  const pending = f.manager.reopenClosedTile();
  await tick();
  assert.equal(await f.manager.reopenClosedTile(), false);
  window.tilora.tiles.create = create;
  await f.manager.restore(createDefaultWorkspace('Other'));
  finish({ success: true, tileId: 'late-view' });
  assert.equal(await pending, false);
  assert(f.destroyed.includes('late-view'));
  await f.manager.restore(snapshot);
  assert.equal(await f.manager.reopenClosedTile(), true);
  assert.deepEqual(f.manager.serialize(w.id, w.name).layout, w.layout);
});

test('player fullscreen follows zoom, counts sleeping siblings in a split and clears with its view', async () => {
  const f = fixture(), split = workspace();
  f.resize(300);
  await f.manager.restore(split);
  const send = (id, entering) => f.events.onFullscreen({ tileId: id, isFullscreen: entering });
  const first = f.manager.getFocusedTile().viewId;
  assert(f.manager.isTileSleeping('second'));
  send(first, true);
  assert.equal(f.moved.at(-1).borderless, false);
  f.manager.toggleZoom();
  assert.equal(f.moved.at(-1).borderless, true);
  send(first, false);
  assert.equal(f.moved.at(-1).borderless, false);
  assert.equal(f.manager.getMenuState(true).zoomed, true);
  send(first, true);
  assert.equal(f.moved.at(-1).borderless, true);
  f.manager.toggleZoom();
  assert.equal(f.moved.at(-1).borderless, false);
  await f.manager.closeTile('second');
  assert.equal(f.moved.at(-1).borderless, true);
  send(first, false);
  assert.equal(f.moved.at(-1).borderless, false);
  send(first, true);
  await f.manager.restore(createDefaultWorkspace('Next'));
  send(first, true);
  assert.equal(f.moved.at(-1).borderless, false);
});

test('toolbar speaker follows the focused tile when only audible playback changes', async () => {
  const f = fixture();
  document.addEventListener = () => {};
  const { TiloraApp } = require('../src/renderer/index.ts');
  const speaker = { dataset: {}, setAttribute(name, value) { this[name] = value; } };
  const app = Object.assign(Object.create(TiloraApp.prototype), { tileManager: f.manager, btnMute: speaker });
  window.tilora.updateTileMenu = async () => {};
  f.manager.setCallbacks({ onMenuChange: () => app.updateTileMenu() });
  await f.manager.restore(workspace());
  assert.equal(speaker.dataset.audio, 'quiet');
  f.events.onAudioState({ tileId: 'view-2', isPlaying: true, isMuted: false });
  assert.equal(speaker.dataset.audio, 'quiet');
  f.manager.focusTile('second');
  assert.equal(speaker.dataset.audio, 'playing');
  f.events.onAudioState({ tileId: 'view-2', isPlaying: false, isMuted: false });
  assert.equal(speaker.dataset.audio, 'quiet');
  await f.manager.toggleMute();
  assert.equal(speaker['aria-pressed'], 'true');
  assert.equal(speaker.dataset.audio, 'muted');
  app.switching = true;
  app.updateTileMenu();
  assert.equal(speaker.disabled, true);
});
