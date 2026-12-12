import { describe, expect, it } from 'vitest';
import { readBodyWithLimit } from '../../src/http/read-body.js';

/** A chunked body with no content-length that never ends unless cancelled. */
function endlessRequest(chunkBytes = 16 * 1024) {
  let pulled = 0;
  let cancelled = false;
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      pulled += chunkBytes;
      controller.enqueue(new Uint8Array(chunkBytes));
    },
    cancel() {
      cancelled = true;
    },
  });
  const req = new Request('https://example.test/webhooks/whoop', {
    method: 'POST',
    body: stream,
    duplex: 'half',
  } as RequestInit & { duplex: 'half' });
  return { req, pulled: () => pulled, cancelled: () => cancelled };
}

describe('readBodyWithLimit', () => {
  it('returns the body when it fits', async () => {
    const req = new Request('https://example.test/', { method: 'POST', body: 'hello' });
    expect((await readBodyWithLimit(req, 5))?.toString('utf8')).toBe('hello');
  });

  it('refuses a declared content-length over the limit without reading', async () => {
    const req = new Request('https://example.test/', {
      method: 'POST',
      body: 'hello',
      headers: { 'content-length': '999999' },
    });
    expect(await readBodyWithLimit(req, 10)).toBeNull();
  });

  it('stops reading a chunked body as soon as it passes the limit', async () => {
    const { req, pulled, cancelled } = endlessRequest();
    expect(await readBodyWithLimit(req, 64 * 1024)).toBeNull();
    expect(cancelled()).toBe(true);
    // Never more than a chunk or two past the limit.
    expect(pulled()).toBeLessThan(64 * 1024 + 4 * 16 * 1024);
  });

  it('returns an empty buffer for a request without a body', async () => {
    const req = new Request('https://example.test/', { method: 'POST' });
    expect((await readBodyWithLimit(req, 10))?.length).toBe(0);
  });
});
