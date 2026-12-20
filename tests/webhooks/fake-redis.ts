/**
 * In-memory stand-in for the node-redis calls the webhook and the analysis
 * queue make. `eval` only understands the retry queue's scripts, told apart
 * by their first line.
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
    minArg: number | string,
    maxArg: number | string,
    options?: { LIMIT?: { offset: number; count: number } }
  ): Promise<string[]> {
    const bound = (v: number | string) => (v === '-inf' ? -Infinity : v === '+inf' ? Infinity : Number(v));
    const [min, max] = [bound(minArg), bound(maxArg)];
    const members = [...this.zset(key).entries()]
      .filter(([, score]) => score >= min && score <= max)
      .sort((a, b) => a[1] - b[1])
      .map(([value]) => value);
    const offset = options?.LIMIT?.offset ?? 0;
    const count = options?.LIMIT?.count ?? members.length;
    return members.slice(offset, offset + count);
  }

  /** Emulates the retry queue's scripts (see CLAIM_SCRIPT, RELEASE_SCRIPT and ENQUEUE_SCRIPT). */
  async eval(script: string, opts: { keys: string[]; arguments: string[] }): Promise<number> {
    if (script.startsWith('-- enqueue')) {
      const [pendingKey, leaseKey, rerunKey] = opts.keys;
      const [member, now, , nudge] = opts.arguments;
      const z = this.zset(pendingKey);
      const score = z.get(member);
      if (score === undefined) {
        if (nudge === '1') return 0;
        z.set(member, Number(now));
        return 1;
      }
      if (this.strings.has(leaseKey)) {
        this.strings.set(rerunKey, '1');
        return 2;
      }
      if (score > Number(now)) z.set(member, Number(now));
      return 0;
    }
    if (script.startsWith('-- settle')) {
      const [pendingKey, leaseKey, metaKey] = opts.keys;
      const [token, member, mode, score, meta, ttl] = opts.arguments;
      if (this.strings.get(leaseKey) !== token) return 0;
      if (mode === 'remove') {
        this.zset(pendingKey).delete(member);
        this.strings.delete(metaKey);
        this.ttls.delete(metaKey);
      } else {
        this.zset(pendingKey).set(member, Number(score));
        this.strings.set(metaKey, meta);
        this.ttls.set(metaKey, Number(ttl));
      }
      return 1;
    }
    if (script.startsWith('-- release')) {
      const [leaseKey] = opts.keys;
      if (this.strings.get(leaseKey) !== opts.arguments[0]) return 0;
      this.strings.delete(leaseKey);
      return 1;
    }
    if (!script.startsWith('-- claim')) throw new Error('FakeRedis: unknown script');
    const [key, leaseKey] = opts.keys;
    const [member, now, lease, , token] = opts.arguments;
    if (leaseKey && this.strings.has(leaseKey)) return 0;
    const z = this.zset(key);
    const score = z.get(member);
    if (score !== undefined && score <= Number(now)) {
      z.set(member, Number(lease));
      if (leaseKey) this.strings.set(leaseKey, token ?? '1');
      return 1;
    }
    return 0;
  }
}
