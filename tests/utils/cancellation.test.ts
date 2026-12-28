import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { httpRequestJson } from '../../src/clients/http.js';
import { IntervalsApiError, RequestCancelledError, type ErrorContext } from '../../src/errors/index.js';
import { ToolRegistry } from '../../src/tools/index.js';
import { runCancellable } from '../../src/utils/cancellation.js';
import { memoize } from '../../src/utils/memo.js';

type Handler = (args: unknown, ctx?: unknown) => Promise<{ isError?: boolean }>;

const request = (method: string) =>
  httpRequestJson({
    url: 'https://example.test/a',
    method,
    context: { operation: 'test' } as ErrorContext,
    toHttpError: (status, context, body) => IntervalsApiError.fromHttpStatus(status, context, body),
    toNetworkError: (context, original) => IntervalsApiError.networkError(context, original),
  });

/** Requests in the order they were made, each open until answered or aborted. */
let requests: Array<{ method: string; aborted: () => boolean; answer: (body?: unknown) => void }>;
let errors: ReturnType<typeof vi.spyOn>;

const requestsMade = (count: number) => vi.waitFor(() => expect(requests).toHaveLength(count));

beforeEach(() => {
  requests = [];
  errors = vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.stubGlobal(
    'fetch',
    vi.fn(
      (_url: unknown, init: RequestInit) =>
        new Promise<Response>((resolve, reject) => {
          requests.push({
            method: init.method ?? 'GET',
            aborted: () => init.signal!.aborted,
            answer: (body = {}) => resolve(Response.json(body)),
          });
          init.signal!.addEventListener('abort', () => reject(init.signal!.reason));
        })
    )
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('a cancelled tool call', () => {
  it('stops the read in progress and makes no more, without reporting an error', async () => {
    const client = new AbortController();
    const call = runCancellable(client.signal, true, async () => {
      await request('GET').catch((error) => expect(error).toBeInstanceOf(RequestCancelledError));
      await request('GET');
    });
    await requestsMade(1);
    client.abort();

    await expect(call).rejects.toBeInstanceOf(RequestCancelledError);
    expect(requests).toHaveLength(1);
    expect(requests[0].aborted()).toBe(true);
    expect(errors).not.toHaveBeenCalled();
  });

  it("doesn't start writing", async () => {
    const client = new AbortController();
    const call = runCancellable(client.signal, false, async () => {
      await request('GET').catch(() => {});
      await request('POST');
    });
    await requestsMade(1);
    client.abort();

    await expect(call).rejects.toBeInstanceOf(RequestCancelledError);
    expect(requests.map((r) => r.method)).toEqual(['GET']);
  });

  it('finishes once it has started writing', async () => {
    const client = new AbortController();
    const call = runCancellable(client.signal, false, async () => {
      await request('POST');
      await request('GET');
      await request('PUT');
      return 'done';
    });
    await requestsMade(1);
    client.abort();
    for (let i = 0; i < 3; i++) {
      await requestsMade(i + 1);
      expect(requests[i].aborted()).toBe(false);
      requests[i].answer();
    }

    await expect(call).resolves.toBe('done');
  });

  it('can stop during a POST that only looks something up', async () => {
    const client = new AbortController();
    const call = runCancellable(client.signal, true, () => request('POST'));
    await requestsMade(1);
    client.abort();

    await expect(call).rejects.toBeInstanceOf(RequestCancelledError);
  });

  it('leaves a shared read running for the other calls waiting on it', async () => {
    const shared = memoize(() => request('GET'));
    const client = new AbortController();
    const first = runCancellable(client.signal, true, shared);
    const second = runCancellable(new AbortController().signal, true, shared);
    await requestsMade(1);
    client.abort();
    requests[0].answer({ timezone: 'UTC' });

    await expect(second).resolves.toEqual({ timezone: 'UTC' });
    await first;
  });
});

it("a registered tool stops on the signal in the SDK's context", async () => {
  const handlers = new Map<string, Handler>();
  new ToolRegistry({ intervals: { accessToken: 'k', athleteId: 'i1' } } as never).registerTools({
    registerTool: (name: string, _config: unknown, handler: Handler) => handlers.set(name, handler),
  } as never);
  vi.mocked(fetch).mockImplementation(async () => Response.json({ id: 'i1', timezone: 'UTC', athlete: { id: 'i1', timezone: 'UTC' } }));
  const client = new AbortController();
  client.abort();

  const result = await handlers.get('get_activity_streams')!({ activity_id: 'i5' }, { mcpReq: { signal: client.signal } });

  expect(result.isError).toBe(true);
  // Only shared settings, which other calls may be waiting for.
  const urls = vi.mocked(fetch).mock.calls.map(([url]) => String(url));
  expect(urls.filter((url) => url.includes('/activity/'))).toEqual([]);
});
