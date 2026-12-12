import { describe, it, expect } from 'vitest';
import { mkdtempSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { migrateDatabase, openDatabaseFile } from '../../src/db/index.js';

describe('openDatabaseFile', () => {
  it('gives every pooled connection the busy timeout and foreign keys, not just the first', async () => {
    const db = openDatabaseFile(join(mkdtempSync(join(tmpdir(), 'domestique-db-')), 'test.db'));
    await migrateDatabase(db);

    // An open transaction holds one connection, so the next query opens another.
    const tx = await db.$client.transaction('write');
    try {
      const [timeout] = (await db.$client.execute('PRAGMA busy_timeout')).rows;
      const [fk] = (await db.$client.execute('PRAGMA foreign_keys')).rows;
      expect(Object.values(timeout)[0]).toBe(5000);
      expect(Object.values(fk)[0]).toBe(1);
    } finally {
      await tx.rollback();
      db.$client.close();
    }
  });
});
