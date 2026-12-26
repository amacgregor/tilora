const { rmSync } = require('node:fs');
const { join } = require('node:path');
for (const dir of process.argv.includes('--release') ? ['dist', 'release'] : ['dist']) {
  rmSync(join(__dirname, '..', dir), { recursive: true, force: true });
}
