import { PassThrough, Readable, pipeline } from 'node:stream';
import type { ByteRange, StorageDriver } from '@cdn/storage';

const MAX_PARALLEL_READS = 4;
let parallelReads = 0;

/**
 * Start all ranges together, streaming the first while buffering the other three.
 * Cap concurrent reads and object size so slow clients cannot queue unbounded data.
 */
export function parallelDelivery(driver: Pick<StorageDriver, 'kind' | 'get'>, key: string, size: number): Readable | null {
  if (driver.kind !== 'B2' || size < 1024 * 1024 || size > 8 * 1024 * 1024 || parallelReads >= MAX_PARALLEL_READS) return null;
  parallelReads++;
  const output = new PassThrough();
  const sources = new Set<Readable>();
  let closed = false;
  const ranges = Array.from({ length: 4 }, (_, i) => ({
    start: Math.floor(i * size / 4),
    end: Math.floor((i + 1) * size / 4) - 1,
  }));

  function closeSources() {
    closed = true;
    for (const source of sources) source.destroy();
  }

  async function* read({ start, end }: ByteRange) {
    let next = start;
    for (let attempt = 0; attempt < 2; attempt++) {
      let source: Readable | undefined;
      try {
        if (closed) throw new Error('Delivery closed');
        source = await driver.get(key, { start: next, end });
        if (closed) throw new Error('Delivery closed');
        sources.add(source);
        for await (const chunk of source as AsyncIterable<Buffer>) {
          if (next + chunk.length > end + 1) throw new Error('Storage returned more bytes than requested');
          next += chunk.length;
          yield chunk;
        }
        if (next <= end) throw new Error('Storage returned an incomplete byte range');
        return;
      } catch (error) {
        if (closed || attempt === 1 || next > end) throw error;
      } finally {
        if (source) {
          sources.delete(source);
          source.destroy();
        }
      }
    }
  }

  async function collect(range: ByteRange) {
    const bytes = Buffer.allocUnsafe(range.end - range.start + 1);
    let offset = 0;
    for await (const chunk of read(range)) {
      chunk.copy(bytes, offset);
      offset += chunk.length;
    }
    return bytes;
  }

  async function* ordered() {
    const pending = ranges.slice(1).map((range) => collect(range).then(
      (bytes) => ({ bytes }),
      (error: unknown) => ({ error }),
    ));
    try {
      yield* read(ranges[0]!);
      for (const part of pending) {
        const result = await part;
        if ('error' in result) throw result.error;
        yield result.bytes;
      }
    } finally {
      closeSources();
      await Promise.all(pending);
    }
  }

  output.once('close', closeSources);
  const input = Readable.from(ordered(), { objectMode: false });
  pipeline(input, output, () => { parallelReads--; });
  return output;
}
