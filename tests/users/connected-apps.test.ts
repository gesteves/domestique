import { describe, it, expect, beforeEach } from 'vitest';
import { createDatabase, migrateDatabase, type Database } from '../../src/db/index.js';
import { oauthAccessToken, oauthClient, oauthConsent, oauthRefreshToken, user } from '../../src/db/schema.js';
import { ConnectedApps } from '../../src/users/connected-apps.js';

describe('ConnectedApps', () => {
  let db: Database;
  let apps: ConnectedApps;

  beforeEach(async () => {
    db = createDatabase(':memory:');
    await migrateDatabase(db);
    apps = new ConnectedApps(db);
    const now = new Date();
    for (const id of ['u1', 'u2']) {
      await db.insert(user).values({ id, name: id, email: `${id}@x.invalid`, emailVerified: false, createdAt: now, updatedAt: now });
    }
  });

  async function addClient(clientId: string, name: string | null, uri: string | null = null) {
    const now = new Date();
    await db.insert(oauthClient).values({ id: `c-${clientId}`, clientId, name, uri, redirectUris: ['https://x.example/cb'], createdAt: now, updatedAt: now });
  }

  async function connect(userId: string, clientId: string, at: Date) {
    const n = Math.random().toString(36).slice(2);
    await db.insert(oauthConsent).values({ id: `consent-${n}`, clientId, userId, scopes: ['offline_access'], createdAt: at, updatedAt: at });
    await db.insert(oauthRefreshToken).values({ id: `rt-${n}`, token: `rt-${n}`, clientId, userId, scopes: ['offline_access'], expiresAt: new Date(at.getTime() + 1e9), createdAt: at });
    await db.insert(oauthAccessToken).values({ id: `at-${n}`, token: `at-${n}`, clientId, userId, scopes: ['offline_access'], expiresAt: new Date(at.getTime() + 1e6), createdAt: at });
  }

  it("lists one athlete's apps, newest first, named by the client or its host", async () => {
    await addClient('claude', 'Claude');
    await addClient('https://chatgpt.com/oauth/client.json', null);
    await addClient('dcr-123', '  ', 'https://inspector.example/app');
    await connect('u1', 'claude', new Date('2026-12-01T00:00:00Z'));
    await connect('u1', 'https://chatgpt.com/oauth/client.json', new Date('2026-12-03T00:00:00Z'));
    await connect('u1', 'dcr-123', new Date('2026-12-02T00:00:00Z'));
    await connect('u2', 'claude', new Date('2026-12-05T00:00:00Z'));

    expect(await apps.list('u1')).toEqual([
      { clientId: 'https://chatgpt.com/oauth/client.json', name: 'chatgpt.com', connectedAt: new Date('2026-12-03T00:00:00Z') },
      { clientId: 'dcr-123', name: 'inspector.example', connectedAt: new Date('2026-12-02T00:00:00Z') },
      { clientId: 'claude', name: 'Claude', connectedAt: new Date('2026-12-01T00:00:00Z') },
    ]);
  });

  it('lists an app consented to twice once, at its latest consent', async () => {
    await addClient('claude', 'Claude');
    await connect('u1', 'claude', new Date('2026-12-01T00:00:00Z'));
    await connect('u1', 'claude', new Date('2026-12-04T00:00:00Z'));

    expect(await apps.list('u1')).toEqual([{ clientId: 'claude', name: 'Claude', connectedAt: new Date('2026-12-04T00:00:00Z') }]);
  });

  it("disconnects an app for one athlete only, deleting their consent and tokens", async () => {
    await addClient('claude', 'Claude');
    await connect('u1', 'claude', new Date('2026-12-01T00:00:00Z'));
    await connect('u2', 'claude', new Date('2026-12-01T00:00:00Z'));

    await apps.disconnect('u1', 'claude');

    expect(await apps.list('u1')).toEqual([]);
    expect(await apps.isConnected('u1', 'claude')).toBe(false);
    expect(await apps.isConnected('u2', 'claude')).toBe(true);
    expect(await apps.list('u2')).toHaveLength(1);
    const owners = async (table: typeof oauthAccessToken | typeof oauthRefreshToken) =>
      (await db.select({ userId: table.userId }).from(table)).map((r) => r.userId);
    expect(await owners(oauthAccessToken)).toEqual(['u2']);
    expect(await owners(oauthRefreshToken)).toEqual(['u2']);
  });
});
