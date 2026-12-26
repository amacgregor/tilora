// Verify the CRX3 developer proof before trusting either the manifest or the ZIP.
import { createHash, createPublicKey, createVerify } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import AdmZip from 'adm-zip';

function fields(bytes: Buffer): Map<number, Buffer[]> {
  const result = new Map<number, Buffer[]>();
  let pos = 0;
  function integer(): number {
    let value = 0;
    for (let shift = 0; shift <= 28 && pos < bytes.length; shift += 7) {
      const byte = bytes[pos++]!;
      value += (byte & 127) * 2 ** shift;
      if (byte < 128) return value;
    }
    throw new Error('Invalid CRX header integer');
  }
  while (pos < bytes.length) {
    const tag = integer();
    const length = integer();
    if (tag % 8 !== 2 || pos + length > bytes.length) throw new Error('Invalid CRX header field');
    const key = Math.floor(tag / 8);
    const values = result.get(key) ?? [];
    values.push(bytes.subarray(pos, pos + length));
    result.set(key, values);
    pos += length;
  }
  return result;
}

export function verifyPackage(data: Buffer, expectedId: string): { archive: Buffer; key: string } {
  if (data.length < 12 || data.toString('ascii', 0, 4) !== 'Cr24' || data.readUInt32LE(4) !== 3) {
    throw new Error('Expected a signed CRX3 extension');
  }
  const length = data.readUInt32LE(8);
  if (length > 1024 * 1024 || 12 + length >= data.length) throw new Error('Invalid CRX header size');
  const header = fields(data.subarray(12, 12 + length));
  const signed = header.get(10000)?.[0];
  const crxId = signed && fields(signed).get(1)?.[0];
  if (!signed || crxId?.length !== 16 ||
      crxId.toString('hex').replace(/./g, n => String.fromCharCode(97 + parseInt(n, 16))) !== expectedId) {
    throw new Error('Extension identity does not match the requested store ID');
  }
  const archive = data.subarray(12 + length);
  for (const proof of [...header.get(2) ?? [], ...header.get(3) ?? []]) {
    const parts = fields(proof);
    const key = parts.get(1)?.[0], signature = parts.get(2)?.[0];
    if (!key || !signature || !createHash('sha256').update(key).digest().subarray(0, 16).equals(crxId)) continue;
    const size = Buffer.alloc(4);
    size.writeUInt32LE(signed.length);
    const verify = createVerify('sha256');
    verify.update('CRX3 SignedData\0').update(size).update(signed).update(archive);
    if (verify.verify(createPublicKey({ key, format: 'der', type: 'spki' }), signature)) {
      return { archive, key: key.toString('base64') };
    }
  }
  throw new Error('Extension signature verification failed');
}

export async function unpackVerifiedPackage(file: string, dest: string, id: string): Promise<string> {
  const { archive, key } = verifyPackage(await fs.readFile(file), id);
  const entries = new AdmZip(archive).getEntries();
  if (entries.length > 20000) throw new Error('Extension has too many files');
  let total = 0;
  await fs.mkdir(dest, { mode: 0o700 });
  for (const entry of entries) {
    const name = entry.entryName.replace(/\/$/, '');
    if (!name || name.split('/').some(part => !part || part === '.' || part === '..') ||
        (name.includes('\0') || /[\\:]/.test(name)) || (entry.attr >>> 16 & 0xf000) === 0xa000) throw new Error('Invalid extension file path');
    total += entry.header.size;
    if (entry.header.size > 128 * 1024 ** 2 || total > 768 * 1024 ** 2) throw new Error('Extension is too large');
    // Chrome's reserved store metadata is not accepted by the unpacked loader.
    if (name === '_metadata' || name.startsWith('_metadata/') || entry.isDirectory) continue;
    const output = path.join(dest, name);
    await fs.mkdir(path.dirname(output), { recursive: true, mode: 0o700 });
    const data = entry.getData();
    if (data.length !== entry.header.size) throw new Error('Invalid extension entry size');
    await fs.writeFile(output, data, { flag: 'wx', mode: 0o600 });
  }
  const manifestFile = path.join(dest, 'manifest.json');
  const manifest = JSON.parse(await fs.readFile(manifestFile, 'utf8')) as { version: string; key?: string };
  if (typeof manifest.version !== 'string' || !/^\d{1,5}(\.\d{1,5}){0,3}$/.test(manifest.version) || (manifest.key && manifest.key !== key)) {
    throw new Error('Invalid extension manifest identity or version');
  }
  manifest.key = key; // Preserve the signed store ID when loaded from a folder.
  await fs.writeFile(manifestFile, JSON.stringify(manifest), { mode: 0o600 });
  return manifest.version;
}
