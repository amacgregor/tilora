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
    tilora: { tiles, onOpenInNewTile: noop, overlay: { enabled: false, onToggleMute: noop } } };
  global.document = { createElement() { const node = { style: {}, dataset: {}, appendChild: noop,
    addEventListener: noop, remove: () => nodes.delete(node) }; return node; } };
  const container = { getBoundingClientRect: () => ({ width, height: 600 }), appendChild(node) { nodes.add(node); } };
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
    urlBar: input, btnWorkspace: button, btnBack: button, btnForward: button, btnReload: button,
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
