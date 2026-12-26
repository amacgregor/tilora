// Opt-in Linux integration test. The driver is included only in this temporary
// package. Normal release builds never include the dialog test double.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { setTimeout: wait } = require('node:timers/promises');

async function run() {
  assert.equal(process.platform, 'linux');
  const { build, Platform } = require('electron-builder');
  const { spawnSync } = require('node:child_process');
  const config = require('../electron-builder.json');
  const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'tilora-keeper-'));
  try {
    const profile = path.join(root, 'keeper-fixture');
    fs.mkdirSync(profile, { mode: 0o700 });
    config.directories.output = path.join(root, 'release');
    config.files.push('scripts/test-keeper.cjs');
    config.extraMetadata.main = 'scripts/test-keeper.cjs';
    await build({ targets: Platform.LINUX.createTarget('dir'), config, publish: 'never' });
    const dir = path.join(config.directories.output, 'linux-unpacked');
    // Only reuse the helper validated by the project's normal Linux setup.
    require('./setup-sandbox.cjs');
    const helper = path.join(path.dirname(require('electron')), 'chrome-sandbox');
    const stat = fs.statSync(helper);
    if (stat.uid === 0 && (stat.mode & 0o7777) === 0o4755) {
      fs.renameSync(path.join(dir, 'chrome-sandbox'), path.join(dir, 'original-helper'));
      fs.symlinkSync(fs.realpathSync(helper), path.join(dir, 'chrome-sandbox'));
    }
    for (const phase of ['install', 'restore', 'update', 'removed']) {
      const child = spawnSync('xvfb-run', ['-a', 'timeout', '240s', path.join(dir, 'tilora'), '--user-data-dir=' + profile], {
        stdio: 'inherit',
        env: { ...process.env, HOME: root, XDG_CONFIG_HOME: path.join(root, 'config'),
          XDG_CACHE_HOME: path.join(root, 'cache'), TILORA_KEEPER_PHASE: phase, LANG: 'en_US.UTF-8' },
      });
      if (child.error) throw child.error;
      assert.equal(child.status, 0, 'Keeper phase failed: ' + phase);
      assert.ok(fs.existsSync(path.join(profile, phase + '.passed')), 'Missing Keeper result: ' + phase);
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

async function test() {
  const { app, Menu, dialog, BrowserWindow, session } = require('electron');
  const id = 'bfogiafebfohielmmehodmfbbebbbpei';
  const phase = process.env.TILORA_KEEPER_PHASE;
  const profile = app.getPath('userData');
  assert.ok(app.isPackaged && phase && path.basename(profile) === 'keeper-fixture');
  let failure;
  dialog.showMessageBox = async (...args) => {
    const options = args.at(-1);
    if (options.title === 'Restore Session') return { response: options.buttons.indexOf('Restore Session') };
    if (options.type === 'error') failure = new Error(options.detail);
    if (options.type === 'info') console.log(options.message);
    const approve = options.buttons?.findIndex(label => label === 'Install' || label === 'Remove');
    return { response: approve >= 0 ? approve : 0 };
  };

  async function until(check, label, duration = 30000) {
    const end = Date.now() + duration;
    do {
      if (failure) throw failure;
      const result = await check();
      if (result) return result;
      await wait(250);
    } while (Date.now() < end);
    throw new Error('Timed out waiting for ' + label);
  }

  const menu = label => until(() => Menu.getApplicationMenu()?.items.find(i => i.label === 'Extensions')
    ?.submenu.items.find(i => i.label === label && i.enabled), label, 190000);
  const click = item => item.click(item, BrowserWindow.getFocusedWindow(), {});
  require('../dist/main/index.js');
  const win = await until(() => BrowserWindow.getAllWindows().find(w => w.tiloraWindowId), 'workspace');
  const ses = session.fromPartition('persist:tilora');
  const root = path.join(ses.storagePath, 'Tilora Extensions');
  const installed = () => ses.extensions.getExtension(id);
  const removed = () => !installed() && !fs.existsSync(path.join(root, id));
  if (phase === 'install') click(await menu('Install Keeper Password Manager…'));
  if (phase === 'removed') {
    await menu('Install Keeper Password Manager…');
    await wait(2000);
    assert.ok(removed());
  } else {
    await menu('Open Keeper');
    assert.equal(installed().id, id);
    assert.equal(JSON.parse(fs.readFileSync(path.join(root, 'installed.json')))[0].id, id);
    console.log('Keeper version', installed().version);
    if (phase === 'update') {
      click(await menu('Check for Keeper Update…'));
      await wait(500);
      const remove = await menu('Remove Keeper…');
      assert.ok(installed());
      click(remove);
      await until(removed, 'uninstall');
    } else {
      const tile = await until(() => win.contentView.children[0]?.webContents, 'tile');
      tile.reload();
      await until(() => !tile.isLoadingMainFrame(), 'tile reload');
      click(await menu('Open Keeper'));
      const popup = await until(() => BrowserWindow.getAllWindows().find(w =>
        w.webContents.getURL().startsWith('chrome-extension://' + id + '/')), 'popup');
      await until(() => !popup.webContents.isLoadingMainFrame(), 'popup load');
      await until(async () => {
        const state = await popup.webContents.executeJavaScript(
          '({id:chrome.runtime.id,text:document.body?.innerText,inputs:document.querySelectorAll("input").length})');
        return state.id === id && (/log in|sign in|create an account/i.test(state.text) ||
          (state.inputs && /email/i.test(state.text)));
      }, 'Keeper sign-in');
    }
  }
  fs.writeFileSync(path.join(profile, phase + '.passed'), '');
  console.log('PASS', phase);
}

if (process.versions.electron) {
  const { app } = require('electron');
  test().then(() => app.exit(0), error => { console.error(error); app.exit(1); });
} else {
  run().catch(error => { console.error(error); process.exitCode = 1; });
}
