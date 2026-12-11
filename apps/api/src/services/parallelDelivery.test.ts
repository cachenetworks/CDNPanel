import { Readable } from 'node:stream';
import { buffer } from 'node:stream/consumers';
import type { ByteRange } from '@cdn/storage';
import { expect, it, vi } from 'vitest';
import { parallelDelivery } from './parallelDelivery.js';

it('streams B2 parts in byte order and resumes a truncated part at the next byte', async () => {
  const size = 1024 * 1024 + 3;
  const data = Buffer.alloc(size);
  for (let i = 0; i < size; i++) data[i] = i % 251;
  const get = vi.fn(async (_key: string, range?: ByteRange) => {
    const { start, end } = range!;
    const first = start === 0;
    return Readable.from([data.subarray(start, first ? start + 100 : end + 1)]);
  });
  const output = parallelDelivery({ kind: 'B2', get }, 'object', size)!;
  expect((await buffer(output)).equals(data)).toBe(true);
  expect(get).toHaveBeenCalledTimes(5);
  expect(get).toHaveBeenCalledWith('object', { start: 100, end: Math.floor(size / 4) - 1 });
});

it('falls back to ordinary delivery for other providers and sizes outside the limit', () => {
  const get = vi.fn();
  expect(parallelDelivery({ kind: 'LOCAL', get }, 'object', 2 * 1024 * 1024)).toBeNull();
  expect(parallelDelivery({ kind: 'B2', get }, 'object', 42)).toBeNull();
  expect(parallelDelivery({ kind: 'B2', get }, 'object', 9 * 1024 * 1024)).toBeNull();
  expect(get).not.toHaveBeenCalled();
});
