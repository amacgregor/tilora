const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { listPackage, extractFile } = require('@electron/asar');
const { getCurrentFuseWire, FuseV1Options } = require('@electron/fuses');

async function verify(dir) {
  const target = path.basename(dir);
  const mac = target === 'mac' || target.startsWith('mac-');
  const executable = path.join(dir, mac ? 'Tilora.app' : target.startsWith('win-') ? 'Tilora.exe' : 'tilora');
  const archive = path.join(mac ? path.join(executable, 'Contents', 'Resources') : path.join(dir, 'resources'), 'app.asar');
  const wire = await getCurrentFuseWire(executable);
  for (const name of ['RunAsNode', 'EnableNodeOptionsEnvironmentVariable', 'EnableNodeCliInspectArguments',
    'OnlyLoadAppFromAsar', 'EnableEmbeddedAsarIntegrityValidation']) {
    const enabled = name === 'OnlyLoadAppFromAsar' || name === 'EnableEmbeddedAsarIntegrityValidation';
    assert.equal(wire[FuseV1Options[name]], (enabled ? '1' : '0').charCodeAt(0), name);
  }
  const files = listPackage(archive).map(f => f.replaceAll('\\', '/').replace(/^\//, ''));
  for (const name of ['dist/main/index.js', 'dist/main/preload.js', 'dist/main/tile-preload.js',
    'dist/main/extension-frame-preload.js', 'dist/main/keeper-privacy-preload.js',
    'node_modules/electron-chrome-extensions/dist/chrome-extension-api.preload.js',
    'dist/renderer/index.html', 'dist/renderer/profile-selector.html']) assert.ok(files.includes(name), name);
  assert.ok(fs.existsSync(path.join(archive + '.unpacked', 'dist/main/crx-worker.js')));
  const dist = files.filter(f => f.startsWith('dist/'));
  assert.ok(!dist.some(f => /overlay|\.map$|\.d\.ts$/.test(f)));
  const main = dist.filter(f => /^dist\/main\/.*\.js$/.test(f) && !f.endsWith('/crx-worker.js'))
    // ASAR splits directory names using the host separator, including on Windows.
    .map(f => extractFile(archive, path.normalize(f)).toString()).join('\n');
  assert.ok(!main.includes('crx-msg-remote'), 'Remote extension handler shipped');
  assert.ok(main.includes('crx-add-listener'), 'Extension adapter missing');
  console.log('Verified', executable);
}

async function main() {
  if (process.argv[2] === '--unpacked') {
    const dirs = process.argv.slice(3);
    assert.ok(dirs.length, 'Pass at least one unpacked build directory');
    for (const dir of dirs) await verify(path.resolve(dir));
    return;
  }
  const names = fs.readdirSync('release');
  const dirs = names.filter(n => /^(linux|win)(-\w+)?-unpacked$|^mac(-arm64)?$/.test(n));
  assert.ok(dirs.length, 'Missing unpacked application');
  for (const dir of dirs) await verify(path.resolve('release', dir));
  const artifacts = names.filter(n => /\.(deb|dmg|exe)$/.test(n));
  assert.ok(artifacts.length, 'Missing installer');
  const sums = [];
  for (const name of artifacts) {
    const hash = createHash('sha256');
    for await (const data of fs.createReadStream(path.join('release', name))) hash.update(data);
    sums.push(hash.digest('hex') + '  ' + name);
  }
  fs.writeFileSync('release/SHA256SUMS', sums.join('\n') + '\n');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
