// Run with Node on a Linux desktop. The child Electron instance uses a disposable profile.
const { app, BrowserWindow, dialog, webContents } = require('electron');
const assert = require('node:assert/strict');
const { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } = require('node:fs');
const { createServer } = require('node:http');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { performance } = require('node:perf_hooks');
const { setTimeout: wait } = require('node:timers/promises');

const args = process.argv.slice(2);
if (process.platform !== 'linux' || !args[0]) {
  throw Error('Usage on Linux: node scripts/benchmark-workspaces.cjs clip.mp4 [--cycles=N | --timings-only]');
}
const cycles = Number(args.find((arg) => arg.startsWith('--cycles='))?.slice(9) ?? 3);
if (!Number.isSafeInteger(cycles) || cycles < 1 || cycles > 50) throw Error('Use 1 to 50 cycles.');

if (!process.versions.electron) {
  const directory = mkdtempSync(path.join(tmpdir(), 'tilora-workspaces-'));
  try {
    const child = require('node:child_process').spawnSync(require('electron'), [__filename, ...args], {
      stdio: 'inherit',
      env: { ...process.env, TILORA_BENCH_PROFILE: directory },
    });
    if (child.error) throw child.error;
    process.exitCode = child.status ?? 1;
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
  return;
}

const profile = process.env.TILORA_BENCH_PROFILE;
if (!profile) throw Error('Start the benchmark with Node so the temporary profile can be cleaned up.');
app.setPath('userData', profile);
app.setPath('sessionData', profile);
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
const clip = readFileSync(process.argv[2]);
const fast = process.argv.includes('--timings-only');
const round = (n) => Math.round(n * 10) / 10;
const leaf = (id) => ({ type: 'leaf', id: 'leaf-' + id, tileId: id });
const split = (id, direction, first, second) => ({ type: 'split', id, direction, ratio: 0.5, first, second });
const report = { cycles: [], timings: [] };

async function until(test) {
  const limit = performance.now() + 15000;
  do {
    const result = await test();
    if (result) return result;
    await wait(10);
  } while (performance.now() < limit);
  throw Error('Timed out waiting for ' + test.toString());
}

function serve(req, res) {
  if (req.url === '/clip.mp4') {
    res.writeHead(200, { 'Content-Type': 'video/mp4', 'Content-Length': clip.length });
    res.end(clip);
    return;
  }
  const video = req.url.startsWith('/video');
  res.writeHead(200, { 'Content-Type': 'text/html' });
  res.end(
    '<title>Tile</title><body>' +
      (video ? '<video preload="none" style="width:100%" src="/clip.mp4"></video>' : 'Fixture') +
      '</body>'
  );
}

function memory() {
  // This includes Chromium zygotes and sandbox helpers omitted by getAppMetrics().
  const queue = [process.pid],
    seen = new Set();
  const byPid = new Map(app.getAppMetrics().map((p) => [p.pid, p.name || p.type]));
  const rssByRoleMiB = {};
  let rss = 0,
    pss = 0,
    readable = 0;
  for (const pid of queue) {
    if (seen.has(pid)) continue;
    const proc = '/proc/' + pid;
    try {
      const status = readFileSync(proc + '/status', 'utf8');
      const kib = Number(status.match(/^VmRSS:\s+(\d+)/m)?.[1] ?? 0);
      rss += kib;
      const role = byPid.get(pid) || 'Other';
      rssByRoleMiB[role] = round((rssByRoleMiB[role] || 0) + kib / 1024);
      seen.add(pid);
      // A child may belong to a thread other than the thread-group leader.
      for (const tid of readdirSync(proc + '/task')) {
        try {
          const children = readFileSync(proc + '/task/' + tid + '/children', 'utf8').trim();
          if (children) queue.push(...children.split(/\s+/).map(Number));
        } catch {
          /* thread exited */
        }
      }
      const rollup = readFileSync(proc + '/smaps_rollup', 'utf8');
      pss += Number(rollup.match(/^Pss:\s+(\d+)/m)[1]);
      readable++;
    } catch {
      /* process exited or the sandbox restricts smaps */
    }
  }
  return {
    rssMiB: round(rss / 1024),
    rssByRoleMiB,
    processes: seen.size,
    pssReadable: readable,
    readablePssMiB: round(pss / 1024),
  };
}

async function run() {
  let port = 0;
  for (let host = 1; host <= 5; host++) {
    const server = createServer(serve);
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, '127.0.0.' + host, resolve);
    });
    port = server.address().port;
  }
  const urls = ['video1', 'video2', 'video3', 'document', 'empty'].map(
    (id, i) => 'http://127.0.0.' + (i + 1) + ':' + port + '/' + id
  );
  const ids = ['v1', 'v2', 'v3', 'doc'];
  const tile = (id, url) => ({ id, url, title: id });
  const workspace = (id, tiles, layout) => ({
    id,
    name: id,
    tiles,
    layout,
    focusedTileId: tiles[0].id,
    createdAt: 1,
    updatedAt: 1,
  });
  const blank = workspace('empty', [tile('empty', urls[4])], leaf('empty'));
  const full = (id) =>
    workspace(
      id,
      ids.map((t, i) => tile(t, urls[i])),
      split(
        'root',
        'vertical',
        split('left', 'horizontal', leaf('v1'), leaf('v2')),
        split('right', 'horizontal', leaf('v3'), leaf('doc'))
      )
    );
  writeFileSync(
    path.join(profile, 'tilora-windows.json'),
    JSON.stringify({ version: 1, windowIds: ['benchmark'] })
  );
  writeFileSync(
    path.join(profile, 'tilora-state-benchmark.json'),
    JSON.stringify({
      version: 1,
      windowId: 'benchmark',
      profileId: 'default',
      activeWorkspaceId: blank.id,
      geometry: { width: 1200, height: 850 },
      workspaces: [
        blank,
        ...Array.from({ length: cycles }, (_, i) => full('cycle' + (i + 1))),
        full('timing'),
      ],
    })
  );
  const show = dialog.showMessageBox.bind(dialog);
  dialog.showMessageBox = (...args) => {
    const options = args.at(-1);
    if (options?.title !== 'Restore Session') return show(...args);
    const response = options.buttons.indexOf('Restore Session');
    assert.ok(response >= 0, 'Expected a session restore action');
    return Promise.resolve({ response });
  };
  require(path.resolve(process.env.TILORA_BENCH_APP || '.', 'dist/main/index.js'));

  const win = await until(() => BrowserWindow.getAllWindows().find((w) => w.tiloraWindowId));
  const get = (url) => webContents.getAllWebContents().find((w) => w.getURL() === url);
  const visible = (w) => win.contentView.children.some((v) => v.webContents === w && v.getBounds().width > 1);
  const ready = (w) => w && !w.isLoadingMainFrame() && visible(w);
  async function select(index) {
    const start = performance.now();
    win.webContents.send('switch-workspace', index);
    const targets = index ? urls.slice(0, 4) : [urls[4]];
    const focused = await until(() => {
      const w = get(targets[0]);
      return ready(w) && w.isFocused() && w;
    });
    await focused.executeJavaScript('document.body.tagName');
    const focusedMs = round(performance.now() - start);
    await until(() => targets.every((url) => ready(get(url))));
    await Promise.all(targets.map((url) => get(url).executeJavaScript('document.body.tagName')));
    assert.ok(focused.isFocused(), 'Selected tile lost keyboard focus during restore');
    return { focusedMs, allMs: round(performance.now() - start) };
  }
  async function startVideos() {
    const videos = urls.slice(0, 3).map(get);
    await Promise.all(videos.map((w) => w.executeJavaScript('document.querySelector("video").play()')));
    await until(async () =>
      (
        await Promise.all(
          videos.map((w) =>
            w.executeJavaScript(
              `(()=>{const v=document.querySelector('video');return !v.paused && v.videoWidth===1920 && v.currentTime>2 && v.getVideoPlaybackQuality().totalVideoFrames>30;})()`
            )
          )
        )
      ).every(Boolean)
    );
    return videos;
  }
  async function settled() {
    await wait(1500);
    const samples = [memory()];
    for (let i = 0; i < 2; i++) {
      await wait(750);
      samples.push(memory());
    }
    return samples.sort((a, b) => a.rssMiB - b.rssMiB)[1];
  }
  await until(() => ready(get(urls[4])));
  if (!fast) {
    report.baseline = await settled();
    for (let cycle = 1; cycle <= cycles; cycle++) {
      const result = { cycle, open: await select(cycle) };
      const videos = await startVideos();
      result.playing = memory();
      await Promise.all(videos.map((w) => w.executeJavaScript('document.querySelector("video").pause()')));
      result.paused = await settled();
      const contents = urls.slice(0, 4).map(get);
      const pids = contents.map((w) => w.getOSProcessId());
      assert.equal(new Set(pids).size, 4);
      await select(0);
      result.switched = await settled();
      result.switchRenderersRemaining = pids.filter((pid) => existsSync('/proc/' + pid)).length;
      assert.ok(contents.every((w) => w.isDestroyed()));
      result.restore = await select(cycle);
      const restored = await startVideos();
      const closedPids = [];
      for (const w of restored) {
        w.focus();
        await until(() => w.isFocused());
        await until(
          async () =>
            (await win.webContents.executeJavaScript("document.querySelector('#url-bar').value")) ===
            w.getURL()
        );
        const pid = w.getOSProcessId();
        win.webContents.send('close-tile');
        await until(() => w.isDestroyed());
        closedPids.push(pid);
      }
      result.afterClose = await settled();
      result.closedRenderersRemaining = closedPids.filter((pid) => existsSync('/proc/' + pid)).length;
      assert.ok(get(urls[3]));
      await select(0);
      result.end = await settled();
      report.cycles.push(result);
      console.log('CYCLE', JSON.stringify(result));
    }
  }
  if (!fast) {
    await wait(20000);
    report.afterIdle = memory();
  }
  for (let i = 0; i < 12; i++) {
    report.timings.push(await select(cycles + 1));
    await select(0);
    await wait(150);
  }
  console.log('REPORT', JSON.stringify(report));
}
run()
  .then(() => app.exit(0))
  .catch((error) => {
    console.error(error);
    app.exit(1);
  });
