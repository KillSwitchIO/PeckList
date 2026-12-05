import { browser } from '@wdio/globals';

// The app's storage in a real browser (IndexedDB), written as a version of PeckList left it.

/** A page of the app's origin that runs none of it: a static file, served by the worker as is. */
const NO_APP = '/favicon.svg';

export interface Document {
  schemaVersion: number;
  entities: Record<string, { id: string }[]>;
}

/**
 * Put a document where a past or future version would have saved it, over whatever is there:
 * `records` as the app saves today (one record per entity), `text` as older versions did (one JSON
 * text). `null` empties storage, as on a new device. The page is reloaded by what comes next.
 *
 * Each write waits for its transaction to commit, not just for its request: the next step leaves
 * the page, and leaving aborts a transaction still open. The old text copy was lost that way on a
 * busy runner (!525, !530), and the app then opened an empty workspace instead of the upgrade page.
 *
 * `tasks`: that many tasks in place of the document's own, each a copy of its first one with its
 * own id and title ("Task 1" and on). They are made in the page: a big document sent through
 * WebDriver stalls Chrome's session. `today`: that many of them start today, the rest undated.
 *
 * Written from a page of the app's origin with no app in it (a static file), not from the app the
 * last step left open: that app keeps its workspace in memory and can save it back over what was
 * just written. The import spec in file-versions found its storage still holding the tasks the
 * test before had imported ("Imported: 0 new tasks"), on every CI run of !616 from 2026-12-04
 * 23:59 UTC.
 */
export async function store(
  document: Document | null,
  form: 'records' | 'text' = 'records',
  tasks = 0,
  today = 0,
) {
  await browser.url(NO_APP);
  await browser.execute(
    async (document, form, tasks, today) => {
      if (document && tasks > 0) {
        const [first] = document.entities.tasks!;
        const now = new Date();
        const date = [now.getFullYear(), now.getMonth() + 1, now.getDate()]
          .map((part) => String(part).padStart(2, '0'))
          .join('-');
        const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
        document.entities.tasks = Array.from({ length: tasks }, (_, index) => ({
          ...first!,
          id: `01PERF${String(index).padStart(20, '0')}`,
          title: `Task ${index + 1}`,
          ...(index < today
            ? { schedule: { start: date, end: null, allDay: true, timeZone: zone } }
            : { schedule: null }),
        }));
      }
      const done = <T>(request: IDBRequest<T>) =>
        new Promise<T>((resolve, reject) => {
          request.onsuccess = () => resolve(request.result);
          request.onerror = () => reject(request.error ?? new Error('IndexedDB failed'));
        });
      const committed = (tx: IDBTransaction) =>
        new Promise((resolve, reject) => {
          tx.oncomplete = resolve;
          tx.onerror = tx.onabort = () => reject(tx.error ?? new Error('IndexedDB failed'));
        });
      const records = await done(indexedDB.open('pecklist-records'));
      const tx = records.transaction(['entities', 'doc'], 'readwrite');
      tx.objectStore('entities').clear();
      tx.objectStore('doc').clear();
      if (document && form === 'records') {
        const { entities, ...doc } = document;
        const order: Record<string, string[]> = {};
        for (const [collection, list] of Object.entries(entities)) {
          order[collection] = list.map((entity) => entity.id);
          for (const entity of list) {
            tx.objectStore('entities').put(entity, `${collection}/${entity.id}`);
          }
        }
        tx.objectStore('doc').put({ doc, order }, 'header');
      }
      await committed(tx);
      records.close();
      const first = await done(indexedDB.open('pecklist'));
      const texts = first.transaction('workspace', 'readwrite');
      texts.objectStore('workspace').clear();
      if (document && form === 'text') {
        texts.objectStore('workspace').put(JSON.stringify(document), 'current');
      }
      await committed(texts);
      first.close();
      // Everything but the switch that keeps the last-seen start screen off (wdio.conf.ts): back on,
      // its copy of a page (headings and all) would match the spec's selectors before the app draws.
      const off = localStorage.getItem('pecklist.startSnapshot.off');
      localStorage.clear();
      if (off !== null) localStorage.setItem('pecklist.startSnapshot.off', off);
    },
    document,
    form,
    tasks,
    today,
  );
}
