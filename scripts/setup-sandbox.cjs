// Reuse an existing distribution-managed helper. This script runs as the developer.
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { execFileSync } = require('node:child_process');

function trustedHelper(file) {
  try {
    const real = fs.realpathSync(file);
    const stat = fs.statSync(real);
    if (!stat.isFile() || stat.uid !== 0 || (stat.mode & 0o7777) !== 0o4755) return false;
    for (let dir = path.dirname(real); ; dir = path.dirname(dir)) {
      const parent = fs.statSync(dir);
      // The developer already controls this checkout. Reject paths another
      // unprivileged account could redirect between inspection and launch.
      if ((parent.uid !== 0 && parent.uid !== process.getuid()) ||
          (parent.mode & 0o002) || ((parent.mode & 0o020) && parent.gid !== 0)) return false;
      if (dir === path.dirname(dir)) break;
    }
    const options = execFileSync('findmnt', ['-n', '-o', 'OPTIONS', '-T', real], { encoding: 'utf8' });
    return !options.trim().split(',').includes('nosuid');
  } catch {
    return false;
  }
}

if (process.platform === 'linux') {
  const local = path.join(path.dirname(require('electron')), 'chrome-sandbox');
  if (!trustedHelper(local)) {
    const installed = [
      '/usr/lib/chromium/chrome-sandbox',
      '/usr/lib/chromium-browser/chrome-sandbox',
      '/opt/google/chrome/chrome-sandbox',
    ].find(trustedHelper);
    if (installed) {
      const link = local + '.' + randomUUID();
      fs.symlinkSync(fs.realpathSync(installed), link);
      try {
        fs.renameSync(link, local);
      } finally {
        fs.rmSync(link, { force: true });
      }
      console.log('Using the installed Chromium sandbox helper:', installed);
    } else {
      console.log('Electron requires working user namespaces or an administrator-installed Chromium sandbox helper.');
    }
  }
}
