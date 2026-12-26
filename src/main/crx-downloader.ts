import { app, net } from 'electron';
import { createWriteStream, promises as fs } from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { Worker } from 'node:worker_threads';

export const KEEPER_ID = 'bfogiafebfohielmmehodmfbbebbbpei';

export async function downloadKeeper(root: string): Promise<string> {
  await fs.mkdir(root, { recursive: true, mode: 0o700 });
  const temp = await fs.mkdtemp(path.join(root, '.install-'));
  try {
    const url = new URL('https://clients2.google.com/service/update2/crx');
    url.search = new URLSearchParams({ response: 'redirect', prodversion: process.versions.chrome,
      acceptformat: 'crx3', x: 'id=' + KEEPER_ID + '&uc' }).toString();
    const response = await net.fetch(url.href, { credentials: 'omit', signal: AbortSignal.timeout(180000) });
    if (!response.ok || !response.body || (response.url && !response.url.startsWith('https:'))) throw new Error('Keeper download failed (HTTP ' + response.status + ')');
    const file = path.join(temp, 'package.crx');
    await pipeline(Readable.fromWeb(response.body as Parameters<typeof Readable.fromWeb>[0]), async function* (source: AsyncIterable<Buffer>) {
      let size = 0;
      for await (const chunk of source) {
        size += chunk.length;
        if (size > 256 * 1024 ** 2) throw new Error('Extension download is too large');
        yield chunk;
      }
    }, createWriteStream(file, { flags: 'wx', mode: 0o600 }));
    const dest = path.join(temp, 'unpacked');
    const version = await new Promise<string>((resolve, reject) => {
      const workerPath = app.isPackaged
        ? path.join(process.resourcesPath, 'app.asar.unpacked', 'dist', 'main', 'crx-worker.js')
        : path.join(__dirname, 'crx-worker.js');
      const worker = new Worker(workerPath, { workerData: { file, dest, id: KEEPER_ID } });
      worker.once('message', resolve);
      worker.once('error', reject);
      worker.once('exit', code => reject(new Error('Extension unpacker exited (' + code + ')')));
    });
    const target = path.join(root, KEEPER_ID, version);
    await fs.mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
    try { await fs.rename(dest, target); }
    catch (error) {
      if (!['ENOTEMPTY', 'EEXIST'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error;
    }
    return target;
  } finally {
    await fs.rm(temp, { recursive: true, force: true });
  }
}
