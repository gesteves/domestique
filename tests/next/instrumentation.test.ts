import { describe, it, expect, vi, afterEach } from 'vitest';
import { onRequestError } from '../../src/instrumentation.js';
import { _setBugsnagClientForTesting } from '../../src/utils/logger.js';

const request = { path: '/consent?code=secret-code', method: 'POST', headers: {} };
const context = { routerKind: 'App Router', routePath: '/consent', routeType: 'action', renderSource: undefined, revalidateReason: undefined } as const;

describe('onRequestError', () => {
  afterEach(() => {
    _setBugsnagClientForTesting(null);
    delete process.env.NEXT_RUNTIME;
    vi.restoreAllMocks();
  });

  it("reports a page's or action's uncaught error to Bugsnag, by route and never by request path", async () => {
    process.env.NEXT_RUNTIME = 'nodejs';
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const notify = vi.fn();
    _setBugsnagClientForTesting({ notify });

    await onRequestError(new Error('boom'), request, context as never);

    expect(notify).toHaveBeenCalledWith(expect.objectContaining({ message: 'boom' }), expect.any(Function));
    const logged = error.mock.calls.flat().join(' ');
    expect(logged).toContain('[Next] POST /consent failed (action)');
    expect(logged).not.toContain('secret-code');
  });

  it('does nothing on the Edge runtime', async () => {
    process.env.NEXT_RUNTIME = 'edge';
    const notify = vi.fn();
    _setBugsnagClientForTesting({ notify });
    await onRequestError(new Error('boom'), request, context as never);
    expect(notify).not.toHaveBeenCalled();
  });
});
