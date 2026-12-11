import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { RoutineClient, RoutineApiError, isPermanentFireError } from '../../src/clients/routine.js';

describe('RoutineClient', () => {
  const mockFetch = vi.fn();
  const client = new RoutineClient({
    url: 'https://routine.invalid/v1/claude_code/routines/trig_1/fire',
    token: 'secret-token',
  });

  beforeEach(() => {
    mockFetch.mockReset();
    vi.stubGlobal('fetch', mockFetch);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('POSTs the message to the fire URL with the routine headers', async () => {
    mockFetch.mockResolvedValueOnce({ ok: true, status: 200, text: () => Promise.resolve('{}') });

    await client.fire('Intervals.icu activity i12345 was uploaded.', 'activity i12345');

    const [url, init] = mockFetch.mock.calls[0];
    expect(url).toBe('https://routine.invalid/v1/claude_code/routines/trig_1/fire');
    expect(init.method).toBe('POST');
    expect(init.headers).toEqual({
      Authorization: 'Bearer secret-token',
      'anthropic-version': '2023-06-01',
      'anthropic-beta': 'experimental-cc-routine-2026-04-01',
      'Content-Type': 'application/json',
    });
    expect(JSON.parse(init.body)).toEqual({ text: 'Intervals.icu activity i12345 was uploaded.' });
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it.each([400, 401, 403, 404, 422])('throws a permanent error on a %i', async (status) => {
    mockFetch.mockResolvedValueOnce({ ok: false, status, text: () => Promise.resolve('nope') });

    const error = await client.fire('i1').catch((e) => e);
    expect(error).toBeInstanceOf(RoutineApiError);
    expect(error.statusCode).toBe(status);
    expect(isPermanentFireError(error)).toBe(true);
  });

  it.each([408, 409, 425, 429, 500, 503])('throws a retryable error on a %i', async (status) => {
    mockFetch.mockResolvedValueOnce({ ok: false, status, text: () => Promise.resolve('') });

    const error = await client.fire('i1').catch((e) => e);
    expect(error.statusCode).toBe(status);
    expect(isPermanentFireError(error)).toBe(false);
  });

  it('throws a retryable error on a timeout', async () => {
    mockFetch.mockRejectedValueOnce(Object.assign(new Error('aborted'), { name: 'TimeoutError' }));

    const error = await client.fire('i1').catch((e) => e);
    expect(error).toBeInstanceOf(RoutineApiError);
    expect(error.message).toContain('timed out after 15s');
    expect(isPermanentFireError(error)).toBe(false);
  });
});
