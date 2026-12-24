import { describe, it, expect, vi } from 'vitest';
import { drain } from '../../src/http/shutdown.js';
import { trackWork } from '../../src/utils/pending-work.js';

const server = (close: (done: () => void) => void) => ({ close: vi.fn(close) }) as never;

describe('drain', () => {
  it('waits for requests, queued work and tracked work', async () => {
    const order: string[] = [];
    let finishRefresh = () => {};
    trackWork(new Promise<void>((resolve) => { finishRefresh = resolve; })).then(() => order.push('refresh'));

    const done = drain({
      stopQueues: async () => void order.push('queues'),
      servers: [server((closed) => { order.push('server'); closed(); })],
    }).then((finished) => order.push(`done ${finished}`));
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(order.some((step) => step.startsWith('done'))).toBe(false);

    finishRefresh();
    await done;
    expect(order.at(-1)).toBe('done true');
    expect(order).toEqual(expect.arrayContaining(['queues', 'server', 'refresh']));
  });

  it('gives up after the timeout', async () => {
    expect(await drain({ stopQueues: () => new Promise(() => {}), servers: [], timeoutMs: 5 })).toBe(false);
  });

  it('goes on when stopping the queues fails', async () => {
    expect(await drain({ stopQueues: () => Promise.reject(new Error('Redis down')), servers: [] })).toBe(true);
  });
});
