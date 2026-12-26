const { test } = require('node:test');
const assert = require('node:assert/strict');
const { generateKeyPairSync, createHash, sign } = require('node:crypto');
const { mkdtemp, readFile, writeFile, rm } = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const Zip = require('adm-zip');
const { verifyPackage, unpackVerifiedPackage } = require('../src/main/crx-package.ts');

function integer(n) {
  const bytes = [];
  while (n >= 128) { bytes.push((n % 128) + 128); n = Math.floor(n / 128); }
  return Buffer.from([...bytes, n]);
}

function field(tag, bytes) {
  return Buffer.concat([integer(tag * 8 + 2), integer(bytes.length), bytes]);
}

function signedExtension() {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const key = publicKey.export({ format: 'der', type: 'spki' });
  const digest = createHash('sha256').update(key).digest().subarray(0, 16);
  const id = Array.from(digest.toString('hex'), c => String.fromCharCode(97 + parseInt(c, 16))).join('');
  const zip = new Zip();
  zip.addFile('manifest.json', Buffer.from(JSON.stringify({ manifest_version: 3, name: 'Fixture', version: '1.2.0' })));
  zip.addFile('_metadata/store', Buffer.from('reserved'));
  const archive = zip.toBuffer();
  const signed = field(1, digest);
  const size = Buffer.alloc(4);
  size.writeUInt32LE(signed.length);
  const signature = sign('sha256', Buffer.concat([Buffer.from('CRX3 SignedData\0'), size, signed, archive]), privateKey);
  const proof = Buffer.concat([field(1, key), field(2, signature)]);
  const header = Buffer.concat([field(3, proof), field(10000, signed)]);
  const prefix = Buffer.alloc(12);
  prefix.write('Cr24'); prefix.writeUInt32LE(3, 4); prefix.writeUInt32LE(header.length, 8);
  return { data: Buffer.concat([prefix, header, archive]), id, key };
}

test('CRX3 installation pins the signer to the store ID and authenticates the archive', () => {
  const { data, id, key } = signedExtension();
  assert.equal(verifyPackage(data, id).key, key.toString('base64'));
  assert.throws(() => verifyPackage(data, 'a'.repeat(32)), /identity/);
  data[data.length - 1] ^= 1;
  assert.throws(() => verifyPackage(data, id), /signature/);
  assert.throws(() => verifyPackage(Buffer.alloc(8), id), /CRX3/);
});

test('unpacking keeps the signed extension ID stable and omits reserved store metadata', async t => {
  const { data, key, id } = signedExtension();
  const root = await mkdtemp(path.join(os.tmpdir(), 'tilora-package-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const file = path.join(root, 'signed.crx'), dest = path.join(root, 'extension');
  await writeFile(file, data);
  assert.equal(await unpackVerifiedPackage(file, dest, id), '1.2.0');
  assert.equal(JSON.parse(await readFile(path.join(dest, 'manifest.json'))).key, key.toString('base64'));
  await assert.rejects(readFile(path.join(dest, '_metadata/store')), { code: 'ENOENT' });
});

test('extension routing binds frame and worker identity and removes remote handlers', () => {
  const patch = require('../scripts/extension-router.cjs');
  const id = 'a'.repeat(32);
  const url = 'chrome-extension://' + id + '/popup.html';
  for (const event of [{ type: 'frame', senderFrame: { url } },
    { type: 'service-worker', serviceWorker: { scope: url } }]) {
    assert.equal(patch.ownsExtension(event, id), true);
    assert.equal(patch.ownsExtension(event, 'b'.repeat(32)), false);
  }
  assert.equal(patch.ownsExtension({ type: 'frame', senderFrame: { url: 'https://' + id } }, id), false);
  assert.equal(patch.ownsExtension({ type: 'frame', senderFrame: null }, id), false);
  const source = require('node:fs').readFileSync(require.resolve('electron-chrome-extensions'), 'utf8');
  const result = patch(source);
  assert.doesNotMatch(result, /handle\("crx-msg-remote"/);
  assert.equal(result.match(/if \(!ownsExtension\(event, extensionId\)\)/g).length, 3);
  assert.throws(() => patch('unexpected upstream version'));
});
