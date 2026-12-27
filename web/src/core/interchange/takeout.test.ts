// A Google Takeout holds every product asked for, not only Tasks: what is not Tasks must not be
// unpacked, or its size (photos, mail) and its faults decide whether the tasks can be imported.
import { describe, expect, it } from 'vitest';
import { detectSource, readPlan } from './index.ts';
import { readZip, writeZip } from './zip.ts';

const TASKS = JSON.stringify({
  kind: 'tasks#taskLists',
  items: [
    {
      kind: 'tasks#taskList',
      id: 'L1',
      title: 'Errands',
      items: [{ kind: 'tasks#task', id: 'a', title: 'Post the letter', status: 'needsAction' }],
    },
  ],
});

/**
 * An archive whose first entry claims to be deflated and is not: unpacking it fails, as unpacking
 * a real one past the size limits does.
 */
function withABrokenFirstEntry(files: { name: string; text: string }[]): Uint8Array {
  const bytes = writeZip(files);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const central = view.getUint32(bytes.length - 22 + 16, true);
  view.setUint16(8, 8, true);
  view.setUint16(central + 10, 8, true);
  return bytes;
}

const takeout = () =>
  withABrokenFirstEntry([
    { name: 'Takeout/Google Photos/2026/IMG_0001.jpg', text: 'not deflate data at all' },
    { name: 'Takeout/Tasks/Tasks.json', text: TASKS },
  ]);

const options = { timeZone: 'America/Chicago', readDate: () => null };

describe('a Google Takeout archive', () => {
  it('has a first entry that cannot be unpacked (the test archive is what it says)', async () => {
    await expect(readZip(takeout())).rejects.toThrow();
  });

  it('is known as Google Tasks and read, whatever else it holds', async () => {
    const files = [{ name: 'takeout.zip', bytes: takeout() }];
    expect(await detectSource(files)).toBe('googleTasks');
    const plan = await readPlan('googleTasks', files, options);
    expect(plan.tasks.map((task) => task.title)).toEqual(['Post the letter']);
  });

  it('unpacks only the entries asked for, and only those count toward the limits', async () => {
    const limits = { entries: 10, entryBytes: 1024 * 1024, totalBytes: TASKS.length };
    const entries = await readZip(takeout(), limits, (name) => name.endsWith('.json'));
    expect(entries.map((entry) => entry.name)).toEqual(['Takeout/Tasks/Tasks.json']);
  });
});
