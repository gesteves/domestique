import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  fetchWithRedirectPolicy,
  httpRequestJson,
  httpRequestText,
  httpRequestVoid,
} from '../../src/clients/http.js';
import { ApiError, IntervalsApiError, type ErrorContext } from '../../src/errors/index.js';

const mockFetch = vi.fn();

const builders = {
  toHttpError: (status: number, context: ErrorContext, body: string | undefined) =>
    IntervalsApiError.fromHttpStatus(status, context, body),
  toNetworkError: (context: ErrorContext, original?: Error) =>
    IntervalsApiError.networkError(context, original),
};

const ctx: ErrorContext = { operation: 'test', resource: 'r' };

beforeEach(() => {
  vi.stubGlobal('fetch', mockFetch);
});

afterEach(() => {
  vi.unstubAllGlobals();
  mockFetch.mockReset();
});

describe('httpRequestJson', () => {
  it('returns parsed JSON on 2xx', async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: () => Promise.resolve({ foo: 'bar' }),
    });

    const result = await httpRequestJson<{ foo: string }>({
      url: 'https://example.test/api',
      context: ctx,
      ...builders,
    });

    expect(result).toEqual({ foo: 'bar' });
  });

  it('throws the caller-provided ApiError subclass on non-2xx and includes the body', async () => {
    mockFetch.mockResolvedValueOnce({
      ok: false,
      status: 404,
      text: () => Promise.resolve('{"error":"not found"}'),
    });

    await expect(
      httpRequestJson({ url: 'https://example.test/missing', context: ctx, ...builders })
    ).rejects.toBeInstanceOf(IntervalsApiError);
  });

  it('throws a networkError when fetch itself rejects', async () => {
    mockFetch.mockRejectedValueOnce(new TypeError('fetch failed'));

    let caught: unknown;
    try {
      await httpRequestJson({ url: 'https://example.test/api', context: ctx, ...builders });
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(IntervalsApiError);
    expect((caught as ApiError).category).toBe('network');
  });

  it('reads the response body only once on the success path', async () => {
    const json = vi.fn().mockResolvedValue({ ok: true });
    const text = vi.fn().mockResolvedValue('');
    mockFetch.mockResolvedValueOnce({ ok: true, status: 200, json, text });

    await httpRequestJson({ url: 'https://example.test/api', context: ctx, ...builders });

    expect(json).toHaveBeenCalledTimes(1);
    expect(text).not.toHaveBeenCalled();
  });

  it('reads the response body only once on the failure path', async () => {
    const text = vi.fn().mockResolvedValue('boom');
    const json = vi.fn();
    mockFetch.mockResolvedValueOnce({ ok: false, status: 500, json, text });

    await expect(
      httpRequestJson({ url: 'https://example.test/api', context: ctx, ...builders })
    ).rejects.toBeInstanceOf(IntervalsApiError);

    expect(text).toHaveBeenCalledTimes(1);
    expect(json).not.toHaveBeenCalled();
  });
});

describe('writes with an unknown outcome', () => {
  const send = async (method: string) =>
    (await httpRequestJson({ url: 'https://example.test/a', method, retry: false, context: ctx, ...builders }).catch((e) => e)) as ApiError;
  const failure = (code?: string) => Object.assign(new TypeError('fetch failed'), { cause: { code } });

  it.each([
    ['a timeout', () => mockFetch.mockRejectedValue(Object.assign(new Error('x'), { name: 'TimeoutError' }))],
    ['a dropped connection', () => mockFetch.mockRejectedValue(failure('ECONNRESET'))],
    ['a server error', () => mockFetch.mockResolvedValue(new Response('', { status: 502 }))],
    ['an answer that cannot be read', () => mockFetch.mockResolvedValue(new Response('{"id":', { status: 200 }))],
  ])('are marked after %s', async (_name, fail) => {
    fail();
    expect((await send('POST')).outcomeUnknown).toBe(true);
  });

  it('are not marked when the request was refused or never sent, or for a read', async () => {
    mockFetch.mockResolvedValue(new Response('', { status: 400 }));
    expect((await send('POST')).outcomeUnknown).toBe(false);
    mockFetch.mockResolvedValue(new Response('', { status: 429 }));
    expect((await send('POST')).outcomeUnknown).toBe(false);
    mockFetch.mockRejectedValue(failure('ECONNREFUSED'));
    expect((await send('POST')).outcomeUnknown).toBe(false);
    mockFetch.mockResolvedValue(new Response('', { status: 502 }));
    expect((await send('GET')).outcomeUnknown).toBe(false);
  });
});

describe('retries', () => {
  const json = (body: unknown, init?: ResponseInit) => new Response(JSON.stringify(body), init);
  const dropped = () => Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNRESET' } });

  it('tries a GET again after a rate limit or a gateway error, and returns the answer', async () => {
    mockFetch
      .mockResolvedValueOnce(json({}, { status: 429 }))
      .mockResolvedValueOnce(json({}, { status: 503 }))
      .mockResolvedValueOnce(json({ ok: 1 }));
    await expect(httpRequestJson({ url: 'https://example.test/a', context: ctx, ...builders })).resolves.toEqual({ ok: 1 });
    expect(mockFetch).toHaveBeenCalledTimes(3);
  });

  it('gives up after two retries with the last error', async () => {
    mockFetch.mockResolvedValue(json({}, { status: 502 }));
    await expect(httpRequestJson({ url: 'https://example.test/a', context: ctx, ...builders })).rejects.toMatchObject({ statusCode: 502 });
    expect(mockFetch).toHaveBeenCalledTimes(3);
  });

  it('tries again after a dropped connection, but not after a timeout or a refused redirect', async () => {
    mockFetch.mockRejectedValueOnce(dropped()).mockResolvedValueOnce(json({ ok: 1 }));
    await expect(httpRequestJson({ url: 'https://example.test/a', context: ctx, ...builders })).resolves.toEqual({ ok: 1 });

    mockFetch.mockReset();
    mockFetch.mockRejectedValue(Object.assign(new Error('timed out'), { name: 'TimeoutError' }));
    await expect(httpRequestJson({ url: 'https://example.test/a', context: ctx, ...builders })).rejects.toBeInstanceOf(IntervalsApiError);
    expect(mockFetch).toHaveBeenCalledTimes(1);

    mockFetch.mockReset();
    mockFetch.mockRejectedValue(Object.assign(new TypeError('fetch failed'), { cause: new Error('unexpected redirect') }));
    await expect(httpRequestJson({ url: 'https://example.test/a', context: ctx, ...builders })).rejects.toBeInstanceOf(IntervalsApiError);
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it("doesn't retry a write, or a GET that opts out", async () => {
    mockFetch.mockResolvedValue(json({}, { status: 503 }));
    await expect(httpRequestJson({ url: 'https://example.test/a', method: 'POST', context: ctx, ...builders })).rejects.toBeInstanceOf(ApiError);
    await expect(httpRequestJson({ url: 'https://example.test/a', retry: false, context: ctx, ...builders })).rejects.toBeInstanceOf(ApiError);
    expect(mockFetch).toHaveBeenCalledTimes(2);
  });

  it('honors a short Retry-After, and fails at once on a long one', async () => {
    mockFetch.mockResolvedValueOnce(json({}, { status: 429, headers: { 'retry-after': '0' } })).mockResolvedValueOnce(json({ ok: 1 }));
    await expect(httpRequestJson({ url: 'https://example.test/a', context: ctx, ...builders })).resolves.toEqual({ ok: 1 });

    mockFetch.mockReset();
    mockFetch.mockResolvedValue(json({}, { status: 429, headers: { 'retry-after': '120' } }));
    await expect(httpRequestJson({ url: 'https://example.test/a', context: ctx, ...builders })).rejects.toMatchObject({ statusCode: 429 });
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it("maps a body that won't parse to the client's error, not a bare SyntaxError", async () => {
    mockFetch.mockResolvedValue(new Response('<html>oops</html>', { status: 200 }));
    await expect(httpRequestJson({ url: 'https://example.test/a', context: ctx, ...builders })).rejects.toBeInstanceOf(IntervalsApiError);
  });
});

describe('httpRequestText', () => {
  it('returns the body text on 2xx', async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      text: () => Promise.resolve('hello'),
    });

    const result = await httpRequestText({
      url: 'https://example.test/api',
      context: ctx,
      ...builders,
    });

    expect(result).toBe('hello');
  });

  it('throws on non-2xx with the response body included', async () => {
    mockFetch.mockResolvedValue({
      ok: false,
      status: 503,
      text: () => Promise.resolve('busy'),
    });

    await expect(
      httpRequestText({ url: 'https://example.test/api', context: ctx, ...builders })
    ).rejects.toBeInstanceOf(IntervalsApiError);
  });
});

describe('httpRequestVoid', () => {
  it('resolves on 2xx without consuming the body', async () => {
    const text = vi.fn().mockResolvedValue('');
    mockFetch.mockResolvedValueOnce({ ok: true, status: 204, text });

    await expect(
      httpRequestVoid({ url: 'https://example.test/api', method: 'DELETE', context: ctx, ...builders })
    ).resolves.toBeUndefined();

    expect(text).not.toHaveBeenCalled();
  });

  it('throws on non-2xx', async () => {
    mockFetch.mockResolvedValueOnce({
      ok: false,
      status: 403,
      text: () => Promise.resolve('forbidden'),
    });

    await expect(
      httpRequestVoid({ url: 'https://example.test/api', method: 'DELETE', context: ctx, ...builders })
    ).rejects.toBeInstanceOf(IntervalsApiError);
  });
});

describe('secret-bearing URLs in error logs', () => {
  it('logs logUrl instead of url when the URL itself is secret', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    mockFetch.mockResolvedValueOnce({ ok: false, status: 500, text: () => Promise.resolve('') });

    await expect(
      httpRequestText({
        url: 'https://calendar.example.test/ics/PRIVATE-TOKEN',
        logUrl: 'calendar feed (URL redacted)',
        context: ctx,
        ...builders,
      })
    ).rejects.toBeInstanceOf(IntervalsApiError);

    const logged = errorSpy.mock.calls.flat().join('\n');
    expect(logged).not.toContain('PRIVATE-TOKEN');
    expect(logged).toContain('calendar feed (URL redacted)');
    errorSpy.mockRestore();
  });

  it('redacts an API key query parameter on network failure', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    mockFetch.mockRejectedValueOnce(new Error('ECONNRESET'));

    await expect(
      httpRequestJson({ url: 'https://example.test/api?key=AIzaSECRET', context: ctx, ...builders })
    ).rejects.toBeInstanceOf(IntervalsApiError);

    const logged = errorSpy.mock.calls.flat().join('\n');
    expect(logged).not.toContain('AIzaSECRET');
    errorSpy.mockRestore();
  });
});

describe('request timeouts', () => {
  it('passes an abort signal to fetch', async () => {
    mockFetch.mockResolvedValueOnce({ ok: true, status: 200, json: () => Promise.resolve({}) });

    await httpRequestJson({ url: 'https://example.test/api', context: ctx, ...builders });

    expect(mockFetch.mock.calls[0][1].signal).toBeInstanceOf(AbortSignal);
  });

  it('reports a timeout as a retryable network error that says it timed out', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    mockFetch.mockRejectedValueOnce(new DOMException('The operation was aborted due to timeout', 'TimeoutError'));

    const err = await httpRequestJson({ url: 'https://example.test/api', context: ctx, timeoutMs: 5000, ...builders }).catch((e) => e);

    expect(err).toBeInstanceOf(IntervalsApiError);
    expect(err.isRetryable).toBe(true);
    expect(err.message).toContain('timed out after 5s');
    errorSpy.mockRestore();
  });

  it('actually aborts a request that never responds', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    mockFetch.mockImplementationOnce((_url: string, init: RequestInit) =>
      new Promise((_resolve, reject) => {
        init.signal?.addEventListener('abort', () => reject(init.signal!.reason));
      })
    );

    const err = await httpRequestJson({ url: 'https://example.test/api', context: ctx, timeoutMs: 20, ...builders }).catch((e) => e);

    expect(err).toBeInstanceOf(IntervalsApiError);
    expect(err.message).toContain('timed out');
    errorSpy.mockRestore();
  });
});

describe('fetchWithRedirectPolicy', () => {
  const redirect = (location: string, status = 301) => new Response(null, { status, headers: { location } });
  const hosts = { hosts: new Set(['www.trainerroad.com']) };

  it("follows fetch's default when no policy is given", async () => {
    mockFetch.mockResolvedValueOnce(new Response('ok'));
    await fetchWithRedirectPolicy('https://a.test/x', {});
    expect(mockFetch.mock.calls[0][1].redirect).toBeUndefined();
  });

  it("asks fetch to refuse redirects with 'error'", async () => {
    mockFetch.mockResolvedValueOnce(new Response('ok'));
    await fetchWithRedirectPolicy('https://a.test/x', {}, 'error');
    expect(mockFetch.mock.calls[0][1].redirect).toBe('error');
  });

  it('follows a redirect to an allowed host', async () => {
    mockFetch.mockResolvedValueOnce(redirect('https://www.trainerroad.com/feed/abc')).mockResolvedValueOnce(new Response('BEGIN:VCALENDAR'));

    const response = await fetchWithRedirectPolicy('https://trainerroad.com/feed/abc', {}, hosts);

    expect(await response.text()).toBe('BEGIN:VCALENDAR');
    expect(mockFetch.mock.calls.map((c) => c[0])).toEqual(['https://trainerroad.com/feed/abc', 'https://www.trainerroad.com/feed/abc']);
    expect(mockFetch.mock.calls[0][1].redirect).toBe('manual');
  });

  it('refuses a redirect to another host, without naming the URL', async () => {
    mockFetch.mockResolvedValueOnce(redirect('https://evil.test/collect?feed=abc'));

    const error = await fetchWithRedirectPolicy('https://trainerroad.com/feed/abc', {}, hosts).catch((e) => e);

    expect(error.message).toContain('evil.test');
    expect(error.message).not.toContain('abc');
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it('refuses a redirect to plain HTTP, even on an allowed host', async () => {
    mockFetch.mockResolvedValueOnce(redirect('http://www.trainerroad.com/feed/abc'));
    await expect(fetchWithRedirectPolicy('https://trainerroad.com/feed/abc', {}, hosts)).rejects.toThrow("isn't allowed");
  });

  it('stops after five redirects', async () => {
    mockFetch.mockImplementation(async () => redirect('https://www.trainerroad.com/loop', 302));
    await expect(fetchWithRedirectPolicy('https://www.trainerroad.com/loop', {}, hosts)).rejects.toThrow('too many redirects');
    expect(mockFetch).toHaveBeenCalledTimes(6);
  });
});

describe('httpRequestText with maxBytes', () => {
  it('reads a body within the limit', async () => {
    mockFetch.mockResolvedValueOnce(new Response('x'.repeat(100)));
    await expect(httpRequestText({ url: 'https://a.test', context: ctx, maxBytes: 100, ...builders })).resolves.toHaveLength(100);
  });

  it('refuses a streamed body over the limit', async () => {
    mockFetch.mockResolvedValueOnce(new Response('x'.repeat(101)));
    await expect(httpRequestText({ url: 'https://a.test', context: ctx, maxBytes: 100, ...builders })).rejects.toBeInstanceOf(ApiError);
  });

  it('refuses a declared Content-Length over the limit without reading it', async () => {
    const body = new ReadableStream({ pull: () => { throw new Error('should not be read'); } });
    mockFetch.mockResolvedValueOnce(new Response(body, { headers: { 'content-length': '5000000' } }));
    const error = await httpRequestText({ url: 'https://a.test', context: ctx, maxBytes: 1024 * 1024, ...builders }).catch((e) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(error.message).toContain('larger than 1 MB');
  });
});
