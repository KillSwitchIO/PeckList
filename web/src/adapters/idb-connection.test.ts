import 'fake-indexeddb/auto';
import { describe, expect, it, vi } from 'vitest';

const opens = vi.hoisted(() => ({ fail: 0 }));
vi.mock('idb', async (original) => {
  const idb = await original<typeof import('idb')>();
  return {
    ...idb,
    openDB: ((...args: Parameters<typeof idb.openDB>) => {
      if (opens.fail > 0) {
        opens.fail -= 1;
        return Promise.reject(new Error('the database would not open'));
      }
      return idb.openDB(...args);
    }) as typeof idb.openDB,
  };
});

const { yieldingConnection } = await import('./idb-connection.ts');

describe('a database connection that gives way', () => {
  // An open that failed (the disk was busy, private browsing got in the way) was kept as the
  // connection: every use after it failed the same way until the page was loaded again.
  it('opens again after an open that failed', async () => {
    const connection = yieldingConnection('pecklist-open-test', 1, (db) => {
      db.createObjectStore('things');
    });
    opens.fail = 1;
    await expect(connection()).rejects.toThrow('would not open');
    const db = await connection();
    expect([...db.objectStoreNames]).toEqual(['things']);
    // And it is kept from then on.
    expect(await connection()).toBe(db);
    db.close();
  });
});
