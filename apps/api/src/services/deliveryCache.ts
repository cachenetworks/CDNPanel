import { pipeline, Readable, Transform } from 'node:stream';

const MAX_OBJECT_BYTES = 8 * 1024 * 1024;
const MAX_CACHE_BYTES = 64 * 1024 * 1024;
const MAX_PENDING_BYTES = 32 * 1024 * 1024;
const TTL_MS = 5 * 60_000;

const entries = new Map<string, { bytes: Buffer; expires: number }>();
let cachedBytes = 0;
let pendingBytes = 0;

export function cachedDelivery(key: string, range: { start: number; end: number } | null = null): Readable | null {
  const entry = entries.get(key);
  if (!entry) return null;
  entries.delete(key);
  if (entry.expires <= Date.now()) {
    cachedBytes -= entry.bytes.length;
    return null;
  }
  entries.set(key, entry);
  return Readable.from([range ? entry.bytes.subarray(range.start, range.end + 1) : entry.bytes]);
}

/** Populate only from complete reads, while streaming the first response with backpressure. */
export function retainDelivery(key: string, size: number, source: Readable): Readable {
  if (size <= 0 || size > MAX_OBJECT_BYTES || pendingBytes + size > MAX_PENDING_BYTES) return source;
  const bytes = Buffer.allocUnsafe(size);
  let offset = 0;
  pendingBytes += size;
  const output = new Transform({
    transform(chunk: Buffer, _encoding, done) {
      if (offset + chunk.length <= size) chunk.copy(bytes, offset);
      offset += chunk.length;
      done(null, chunk);
    },
    flush(done) {
      if (offset === size) {
        cachedBytes -= entries.get(key)?.bytes.length ?? 0;
        entries.delete(key);
        while (cachedBytes + size > MAX_CACHE_BYTES || entries.size >= 2048) {
          const oldest = entries.keys().next().value!;
          cachedBytes -= entries.get(oldest)!.bytes.length;
          entries.delete(oldest);
        }
        entries.set(key, { bytes, expires: Date.now() + TTL_MS });
        cachedBytes += size;
      }
      done();
    },
  });
  pipeline(source, output, () => { pendingBytes -= size; });
  return output;
}
