import { Readable } from 'node:stream';
import { buffer } from 'node:stream/consumers';
import { expect, it, vi } from 'vitest';
import { cachedDelivery, retainDelivery } from './deliveryCache.js';

it('streams the original and serves full and ranged reads from the cache until expiry', async () => {
  vi.useFakeTimers();
  try {
    const data = Buffer.from('hello');
    expect(await buffer(retainDelivery('complete', data.length, Readable.from([data])))).toEqual(data);
    expect(await buffer(cachedDelivery('complete')!)).toEqual(data);
    expect(await buffer(cachedDelivery('complete', { start: 1, end: 3 })!)).toEqual(Buffer.from('ell'));
    vi.advanceTimersByTime(5 * 60_000);
    expect(cachedDelivery('complete')).toBeNull();
  } finally {
    vi.useRealTimers();
  }
});

it('does not retain incomplete reads or storage failures', async () => {
  const data = Buffer.from('hello');
  await buffer(retainDelivery('truncated', data.length + 1, Readable.from([data])));
  expect(cachedDelivery('truncated')).toBeNull();
  async function* fail() {
    yield data;
    throw new Error('storage disconnected');
  }
  await expect(buffer(retainDelivery('failed', data.length, Readable.from(fail())))).rejects.toThrow('storage disconnected');
  expect(cachedDelivery('failed')).toBeNull();
});
