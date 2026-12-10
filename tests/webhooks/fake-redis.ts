/**
 * In-memory stand-in for the node-redis calls the webhook and the analysis
 * queue make. `eval` only understands the queue's claim script.
 */
export class FakeRedis {
  strings = new Map<string, string>();
  ttls = new Map<string, number>();
  zsets = new Map<string, Map<string, number>>();

  private zset(key: string): Map<string, number> {
    let z = this.zsets.get(key);
    if (!z) {
      z = new Map();
      this.zsets.set(key, z);
    }
    return z;
  }

  async get(key: string): Promise<string | null> {
    return this.strings.get(key) ?? null;
  }

  async set(
    key: string,
    value: string,
    options?: { condition?: 'NX' | 'XX'; expiration?: { type: string; value: number } }
  ): Promise<string | null> {
    if (options?.condition === 'NX' && this.strings.has(key)) return null;
    this.strings.set(key, value);
    if (options?.expiration) this.ttls.set(key, options.expiration.value);
    return 'OK';
  }

  async del(key: string): Promise<number> {
    const existed = this.strings.delete(key) || this.zsets.delete(key);
    this.ttls.delete(key);
    return existed ? 1 : 0;
  }

  async zAdd(
    key: string,
    member: { score: number; value: string },
    options?: { condition?: 'NX' | 'XX' }
  ): Promise<number> {
    const z = this.zset(key);
    const exists = z.has(member.value);
    if (options?.condition === 'NX' && exists) return 0;
    z.set(member.value, member.score);
    return exists ? 0 : 1;
  }

  async zRem(key: string, value: string): Promise<number> {
    return this.zset(key).delete(value) ? 1 : 0;
  }

  async zScore(key: string, value: string): Promise<number | null> {
    return this.zset(key).get(value) ?? null;
  }

  async zRangeByScore(
    key: string,
    min: number,
    max: number,
    options?: { LIMIT?: { offset: number; count: number } }
  ): Promise<string[]> {
    const members = [...this.zset(key).entries()]
      .filter(([, score]) => score >= min && score <= max)
      .sort((a, b) => a[1] - b[1])
      .map(([value]) => value);
    const offset = options?.LIMIT?.offset ?? 0;
    const count = options?.LIMIT?.count ?? members.length;
    return members.slice(offset, offset + count);
  }

  /** Emulates the claim script: move a due member to the lease deadline. */
  async eval(_script: string, opts: { keys: string[]; arguments: string[] }): Promise<number> {
    const [key] = opts.keys;
    const [member, now, lease] = opts.arguments;
    const z = this.zset(key);
    const score = z.get(member);
    if (score !== undefined && score <= Number(now)) {
      z.set(member, Number(lease));
      return 1;
    }
    return 0;
  }
}
