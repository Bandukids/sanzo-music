import {readFile} from 'node:fs/promises';
import {promisify} from 'node:util';
import {gzip} from 'node:zlib';

const compress = promisify(gzip);
export function acceptsGzip(header) {
  // Only use an explicit gzip offer, including a nonzero quality value.
  return header?.split(',').some(value => {
    const offer = /^\s*gzip\s*(?:;\s*q\s*=\s*([\d.]+))?\s*$/i.exec(value);
    if (!offer) return false;
    const quality = Number(offer[1] ?? 1);
    return quality > 0 && quality <= 1;
  });
}

// Per-server cache. The caller restricts inputs to public text files <= 1 MiB.
// Sharing promises also coalesces concurrent cold requests for the same file.
export function createGzipCache() {
  const entries = new Map();
  return (file, etag) => {
    const cached = entries.get(file);
    if (cached?.etag === etag) return cached.bytes;
    if (!cached && entries.size >= 32) entries.delete(entries.keys().next().value);
    const bytes = readFile(file).then(data => compress(data));
    entries.set(file,{etag,bytes});
    bytes.catch(() => {
      if (entries.get(file)?.bytes === bytes) entries.delete(file);
    });
    return bytes;
  };
}
