import { describe, expect, it } from 'vitest';
import { createChronoDateParser } from '../../adapters/chrono-date-parser.ts';
import { testContext } from '../../test/fixtures.ts';
import { members } from '../ops.ts';
import { createWorkspace } from '../workspace.ts';
import { createList, inboxList } from '../lists.ts';
import { createTag } from '../tags.ts';
import { createTask, updateTask } from '../tasks.ts';
import { checkSizes, EXPORT_TARGETS, exportFor, ImportError } from './index.ts';
import { applyImport, planSummary, replaceable } from './apply.ts';
import { parseCsv, toCsv } from './csv.ts';
import { dateReader, ruleWords, scheduleWords } from './dateText.ts';
import { parseGoogleTasks } from './googleTasks.ts';
import { exportIcal, parseIcal } from './ical.ts';
import { withoutAttachments, type ImportPlan } from './model.ts';
import { exportOutlook, parseOutlook } from './outlook.ts';
import { exportThings, THINGS_BATCH, thingsUrl } from './things.ts';
import { parseTickTick } from './ticktick.ts';
import { exportTodoist, parseTodoist, projectName } from './todoist.ts';
import { isZip, readZip, streamOf, writeZip, ZIP_LIMITS } from './zip.ts';

const ZONE = 'America/Chicago';
// A Sunday, so "every monday" is the next day.
const REFERENCE = new Date('2026-10-25T15:00:00Z');

function landed(plan: ImportPlan) {
  const ctx = testContext();
  const ws = applyImport(ctx, createWorkspace(ctx), plan, { intoSameNamed: true }).workspace;
  const names = new Map(ws.entities.tags.map((tag) => [tag.id, tag.name]));
  const task = (title: string) => ws.entities.tasks.find((each) => each.title === title)!;
  const tagsOf = (title: string) =>
    members(task(title).tags)
      .map((id) => names.get(id))
      .sort();
  return { ctx, ws, task, tagsOf };
}

const reader = () => {
  const ctx = testContext();
  return dateReader({
    workspace: createWorkspace(ctx),
    parser: createChronoDateParser(),
    reference: REFERENCE,
    timeZone: ZONE,
  });
};

describe('dates as words', () => {
  it.each([
    ['behind', 'Pacific/Pago_Pago', '2026-11-07', '2026-11-07T09:00'],
    ['ahead of', 'Pacific/Kiritimati', '2026-11-09', '2026-11-08T09:00'],
  ])('counts from a zone %s the browser', (_where, timeZone, tomorrow, nineAm) => {
    const read = dateReader({
      workspace: createWorkspace(testContext()),
      parser: createChronoDateParser(),
      reference: new Date('2026-11-07T10:30:00Z'),
      timeZone,
    });
    expect(read('tomorrow')?.schedule?.start).toBe(tomorrow);
    expect(read('9am')?.schedule?.start).toBe(nineAm);
  });

  it('reads the dates and repeats Todoist writes, and writes ours back as it reads them', () => {
    const read = reader();
    expect(read('2026-11-04')).toEqual({
      schedule: { start: '2026-11-04', end: null, allDay: true, timeZone: ZONE },
      recurrence: null,
    });
    expect(read('Nov 4 2026 at 14:30')?.schedule?.start).toBe('2026-11-04T14:30');
    const weekly = read('every monday at 9am');
    expect(weekly?.recurrence).toContain('FREQ=WEEKLY');
    expect(weekly?.schedule?.start).toBe('2026-10-26T09:00');
    expect(read('every! 3 days')?.recurrence).toContain('X-PL-FROM=COMPLETION');
    expect(ruleWords({ freq: 'DAILY', interval: 3, fromCompletion: true })).toBe('every! 3 days');
    expect(read('every monday starting Nov 9 2026')?.schedule?.start).toBe('2026-11-09');
    expect(read('whenever')).toBeNull();
    // Out and back.
    const out = scheduleWords(
      { start: '2026-11-09T14:30', end: null, allDay: false, timeZone: ZONE },
      'FREQ=WEEKLY;INTERVAL=1;BYDAY=MO',
    );
    expect(out).toBe('every monday at 14:30 starting Nov 9 2026');
    expect(read(out)).toMatchObject({
      schedule: { start: '2026-11-09T14:30', allDay: false },
      recurrence: expect.stringContaining('BYDAY=MO'),
    });
  });
});

describe('Todoist', () => {
  const header =
    'TYPE,CONTENT,DESCRIPTION,PRIORITY,INDENT,AUTHOR,RESPONSIBLE,DATE,DATE_LANG,TIMEZONE,DURATION,DURATION_UNIT,DEADLINE,DEADLINE_LANG';
  const file = [
    header,
    'task,Plant bulbs @yard @fall,Tulips,1,1,,,2026-11-04,en,,,,,',
    'note,Deep enough this time,,,,,,,,,,,,',
    'task,Dig holes,,4,2,,,,,,,,,',
    'task,Buy compost,,4,3,,,,,,,,,',
    'section,Later,,,,,,,,,,,,',
    'task,Rake leaves,,3,1,,,every monday at 9am,en,,30,minute,Nov 30 2026,en',
    'task,Mystery,,2,1,,,someday maybe,en,,,,,',
  ].join('\n');

  it('takes projects by file name, labels as tags, nesting, notes as notes, dates and repeats', () => {
    expect(projectName('backup/Garden [2203306141].csv')).toBe('Garden');
    const plan = parseTodoist([{ name: 'Garden.csv', text: file }], { readDate: reader() });
    expect(plan.notes).toMatchObject({ commentsAsNotes: 1, sectionsDropped: 1, dateUnread: 1 });
    const { task, tagsOf } = landed(plan);
    expect(task('Plant bulbs')).toMatchObject({
      priority: 3,
      notes: 'Tulips\n\nDeep enough this time',
      schedule: { start: '2026-11-04', allDay: true },
    });
    expect(tagsOf('Plant bulbs')).toEqual(['fall', 'yard']);
    expect(task('Dig holes').parentId).toBe(task('Plant bulbs').id);
    expect(task('Buy compost').parentId).toBe(task('Dig holes').id);
    expect(task('Rake leaves')).toMatchObject({
      parentId: null,
      priority: 1,
      schedule: { start: '2026-10-26T09:00', end: '2026-10-26T09:30' },
      due: { at: '2026-11-30' },
    });
    expect(task('Rake leaves').recurrence).toContain('BYDAY=MO');
    expect(task('Mystery').priority).toBe(2);
  });

  it('writes a project file Todoist reads, and it reads back the same', () => {
    const { ws } = landed(
      parseTodoist([{ name: 'Garden.csv', text: file }], { readDate: reader() }),
    );
    const files = exportTodoist(ws);
    expect(files.map((each) => each.name)).toEqual(['Garden.csv']);
    const rows = parseCsv(files[0]!.text);
    expect(rows[0]).toEqual(header.split(','));
    expect(rows[1]!.slice(0, 5)).toEqual([
      'task',
      'Plant bulbs @yard @fall',
      'Tulips\n\nDeep enough this time',
      '1',
      '1',
    ]);
    const again = landed(parseTodoist(files, { readDate: reader() }));
    expect(again.task('Buy compost').parentId).toBe(again.task('Dig holes').id);
    expect(again.tagsOf('Plant bulbs')).toEqual(['fall', 'yard']);
    expect(again.task('Rake leaves')).toMatchObject({
      schedule: { start: '2026-10-26T09:00', end: '2026-10-26T09:30' },
      due: { at: '2026-11-30' },
    });
    expect(again.task('Rake leaves').recurrence).toContain('BYDAY=MO');
  });

  // Todoist's DATE holds a repeat's words and never its next date.
  describe('repeats, imported on a Saturday', () => {
    const saturday = () =>
      dateReader({
        workspace: createWorkspace(testContext()),
        parser: createChronoDateParser(),
        reference: new Date('2026-11-14T20:25:00Z'),
        timeZone: ZONE,
      });
    const repeats = [
      header,
      'task,Bins out,,4,1,,,every Tue,en,America/Chicago,,,,',
      'task,Weigh in,,4,1,,,every Sat,en,America/Chicago,,,,',
      'task,Paper bins,,4,1,,,every 2 weeks Tue,en,America/Chicago,,,,',
      'task,Stretch,,4,1,,,every 2 days at 5:00 pm,en,America/Chicago,,,,',
      'task,Walk the dog,,4,1,,,every day at 6:00 pm,en,America/Chicago,,,,',
      'task,Oil change,,4,1,,,every! 2 weeks at 2:45 pm,en,America/Chicago,,,,',
      'task,Gutters,,4,1,,,every 6 months,en,America/Chicago,,,,',
      'task,Pay rent,,4,1,,,every 1st,en,America/Chicago,,,,',
      'task,Dentist,,4,1,,,every 6 months starting Dec 3 2026,en,America/Chicago,,,,',
      'task,Renew passport,,4,1,,,every year due Mar 3 2027,en,America/Chicago,,,,',
      'task,Read aloud,,4,1,,,every 3 days at noon,en,America/Chicago,,,,',
    ].join('\n');
    const plan = () =>
      parseTodoist([{ name: 'House.csv', text: repeats }], { readDate: saturday() });

    it('starts each on a day of its own, and keeps the days of "every 2 weeks Tue"', () => {
      const { task } = landed(plan());
      const start = (title: string) => task(title).schedule?.start;
      expect(start('Bins out')).toBe('2026-11-17');
      expect(start('Weigh in')).toBe('2026-11-14');
      expect(start('Paper bins')).toBe('2026-11-17');
      expect(task('Paper bins').recurrence).toBe('FREQ=WEEKLY;INTERVAL=2;BYDAY=TU');
      expect(start('Walk the dog')).toBe('2026-11-14T18:00');
      expect(start('Pay rent')).toBe('2026-12-01');
      expect(start('Dentist')).toBe('2026-12-03');
    });

    it('lists the repeats whose start it had to guess, and only those', () => {
      const read = plan();
      const titles = (read.guessedStarts ?? []).map(
        (key) => read.tasks.find((task) => task.key === key)!.title,
      );
      expect(titles).toEqual(['Paper bins', 'Stretch', 'Oil change', 'Gutters', 'Read aloud']);
      expect(read.notes.repeatStartGuessed).toBe(5);
    });

    it('reads back from its own export with the same starts and rules, and guesses none', () => {
      const first = landed(plan());
      const files = exportTodoist(first.ws);
      const read = parseTodoist(files, { readDate: saturday() });
      expect(read.guessedStarts ?? []).toEqual([]);
      const again = landed(read);
      for (const each of first.ws.entities.tasks.filter((task) => task.recurrence)) {
        expect([
          each.title,
          again.task(each.title).schedule?.start,
          again.task(each.title).recurrence,
        ]).toEqual([each.title, each.schedule?.start, each.recurrence]);
      }
    });
  });
});

describe('Google Tasks', () => {
  it('takes Takeout lists, in position order, with subtasks, due days and done ones', () => {
    const takeout = JSON.stringify({
      kind: 'tasks#taskLists',
      items: [
        {
          kind: 'tasks#taskList',
          id: 'L1',
          title: 'Errands',
          items: [
            {
              kind: 'tasks#task',
              id: 'b',
              title: 'Second',
              position: '00000000000000000002',
              status: 'needsAction',
              due: '2026-11-04T00:00:00.000Z',
            },
            {
              kind: 'tasks#task',
              id: 'a',
              title: 'First',
              position: '00000000000000000001',
              status: 'completed',
              completed: '2026-10-20T12:00:00.000Z',
              notes: 'Done early',
            },
            {
              kind: 'tasks#task',
              id: 'c',
              title: 'Under second',
              parent: 'b',
              position: '00000000000000000000',
              status: 'needsAction',
            },
            { kind: 'tasks#task', id: 'd', title: 'Gone', deleted: true, status: 'needsAction' },
          ],
        },
      ],
    });
    const plan = parseGoogleTasks(takeout, { timeZone: ZONE });
    expect(plan.tasks.filter((each) => !each.parentKey).map((each) => each.title)).toEqual([
      'First',
      'Second',
    ]);
    const { task, ws } = landed(plan);
    expect(ws.entities.lists.some((list) => list.name === 'Errands')).toBe(true);
    expect(task('First')).toMatchObject({
      status: 'done',
      notes: 'Done early',
      completedAt: '2026-10-20T12:00:00.000Z',
    });
    expect(task('Second').schedule).toMatchObject({ start: '2026-11-04', allDay: true });
    expect(task('Under second').parentId).toBe(task('Second').id);
    expect(ws.entities.tasks.some((each) => each.title === 'Gone')).toBe(false);
  });
});

describe('Microsoft To Do through Outlook', () => {
  const header =
    '"Subject","Start Date","Due Date","Reminder On/Off","Reminder Date","Reminder Time","Date Completed","% Complete","Total Work","Actual Work","Billing Information","Categories","Companies","Contacts","Mileage","Notes","Priority","Private","Role","Schedule+ Priority","Sensitivity","Status"';
  it('reads US dates, reminders, categories, priority and status', () => {
    const text = [
      header,
      '"Call plumber","11/4/2026","11/6/2026","True","11/4/2026","2:30:00 PM","","0%","","","","Home;Calls","","","","Ask about the valve","High","False","","","Normal","Not Started"',
      '"Pay rent","","10/1/2026","False","","","10/1/2026","100%","","","","","","","","","Normal","False","","","Normal","Completed"',
    ].join('\r\n');
    const { task, tagsOf } = landed(parseOutlook({ name: 'Tasks.csv', text }, { timeZone: ZONE }));
    expect(task('Call plumber')).toMatchObject({
      priority: 3,
      notes: 'Ask about the valve',
      schedule: { start: '2026-11-04', allDay: true },
      due: { at: '2026-11-06' },
      reminders: [{ at: '2026-11-04T14:30' }],
    });
    // Tag names are kept lowercase.
    expect(tagsOf('Call plumber')).toEqual(['calls', 'home']);
    expect(task('Pay rent')).toMatchObject({ status: 'done', schedule: { start: '2026-10-01' } });
  });

  it('sees a day-first file, and writes one Outlook reads back the same', () => {
    const text = [
      header,
      '"Late","","25/11/2026","False","","","","0%","","","","","","","","","Low","False","","","Normal","Not Started"',
    ].join('\n');
    const { ws, task } = landed(parseOutlook({ name: 'Tasks.csv', text }, { timeZone: ZONE }));
    expect(task('Late')).toMatchObject({ priority: 1, schedule: { start: '2026-11-25' } });
    const files = exportOutlook(ws);
    expect(parseCsv(files[0]!.text)[1]!.slice(0, 3)).toEqual(['Late', '11/25/2026', '11/25/2026']);
    const again = landed(parseOutlook(files[0]!, { timeZone: ZONE }));
    expect(again.task('Late')).toMatchObject({ priority: 1, schedule: { start: '2026-11-25' } });
  });
});

describe('iCalendar tasks', () => {
  const ics = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'X-WR-CALNAME:House',
    'BEGIN:VTODO',
    'UID:p1',
    'SUMMARY:Fix the gate\\, again',
    'DESCRIPTION:Hinge is loose.\\nBring screws.',
    'DTSTART;TZID=America/Chicago:20261104T143000',
    'DURATION:PT45M',
    'PRIORITY:1',
    'CATEGORIES:yard,tools',
    'RRULE:FREQ=WEEKLY;BYDAY=WE',
    'STATUS:NEEDS-ACTION',
    'BEGIN:VALARM',
    'ACTION:DISPLAY',
    'TRIGGER:-PT15M',
    'END:VALARM',
    'END:VTODO',
    'BEGIN:VTODO',
    'UID:c1',
    'SUMMARY:Buy screws',
    'RELATED-TO;RELTYPE=PARENT:p1',
    'DUE;VALUE=DATE:20261103',
    'STATUS:COMPLETED',
    'COMPLETED:20261103T180000Z',
    'BEGIN:VALARM',
    'TRIGGER;RELATED=END:-P1D',
    'END:VALARM',
    'END:VTODO',
    'BEGIN:VTODO',
    'UID:x1',
    'SUMMARY:Skip the party',
    'STATUS:CANCELLED',
    'PRIORITY:9',
    'END:VTODO',
    'END:VCALENDAR',
  ].join('\r\n');

  it('takes the calendar as a list, and its tasks with times, repeats, alarms and parents', () => {
    const { task, tagsOf } = landed(
      parseIcal([{ name: 'house.ics', text: ics }], { timeZone: ZONE }),
    );
    expect(task('Fix the gate, again')).toMatchObject({
      notes: 'Hinge is loose.\nBring screws.',
      priority: 3,
      schedule: { start: '2026-11-04T14:30', end: '2026-11-04T15:15', timeZone: ZONE },
      reminders: [{ before: 15 }],
    });
    expect(task('Fix the gate, again').recurrence).toContain('BYDAY=WE');
    expect(tagsOf('Fix the gate, again')).toEqual(['tools', 'yard']);
    expect(task('Buy screws')).toMatchObject({
      status: 'done',
      completedAt: '2026-11-03T18:00:00.000Z',
      schedule: { start: '2026-11-03', allDay: true },
      // A day before the day's midnight: 33 hours before its 9:00.
      reminders: [{ before: 1980 }],
    });
    expect(task('Buy screws').parentId).toBe(task('Fix the gate, again').id);
    expect(task('Skip the party')).toMatchObject({ status: 'wontdo', priority: 1 });
  });

  it('writes a calendar of VTODOs that reads back the same', () => {
    const { ws } = landed(parseIcal([{ name: 'house.ics', text: ics }], { timeZone: ZONE }));
    const files = exportIcal(ws, null, { now: REFERENCE });
    expect(files.map((each) => each.name)).toEqual(['House.ics']);
    expect(files[0]!.text).toContain('SUMMARY:Fix the gate\\, again');
    expect(
      files[0]!.text.split('\r\n').every((line) => new TextEncoder().encode(line).length <= 75),
    ).toBe(true);
    const again = landed(parseIcal(files, { timeZone: ZONE }));
    expect(again.task('Fix the gate, again')).toMatchObject({
      priority: 3,
      schedule: { start: '2026-11-04T14:30', end: '2026-11-04T15:15' },
      reminders: [{ before: 15 }],
    });
    expect(again.task('Buy screws')).toMatchObject({
      status: 'done',
      reminders: [{ before: 1980 }],
    });
    expect(again.task('Buy screws').parentId).toBe(again.task('Fix the gate, again').id);
    expect(again.tagsOf('Fix the gate, again')).toEqual(['tools', 'yard']);
  });
});

describe('Things', () => {
  it('makes projects first, then open to-dos with their dates, tags and checklist', () => {
    const { ws } = landed(
      parseIcal(
        [
          {
            name: 'h.ics',
            text: [
              'BEGIN:VCALENDAR',
              'X-WR-CALNAME:House',
              'BEGIN:VTODO',
              'UID:p',
              'SUMMARY:Gate',
              'DTSTART:20261104T203000Z',
              'CATEGORIES:yard',
              'PRIORITY:1',
              'RRULE:FREQ=DAILY',
              'END:VTODO',
              'BEGIN:VTODO',
              'UID:c',
              'SUMMARY:Screws',
              'RELATED-TO:p',
              'END:VTODO',
              'BEGIN:VTODO',
              'UID:d',
              'SUMMARY:Done one',
              'STATUS:COMPLETED',
              'END:VTODO',
              'END:VCALENDAR',
            ].join('\r\n'),
          },
        ],
        { timeZone: ZONE },
      ),
    );
    const out = exportThings(ws);
    expect(out.batches[0]).toEqual([{ type: 'project', attributes: { title: 'House' } }]);
    expect(out.batches[1]).toEqual([
      {
        type: 'to-do',
        attributes: {
          title: 'Gate',
          list: 'House',
          when: '2026-11-04@14:30',
          tags: ['yard'],
          'checklist-items': [{ type: 'checklist-item', attributes: { title: 'Screws' } }],
        },
      },
    ]);
    expect([out.repeatsDropped, out.prioritiesDropped]).toEqual([1, 1]);
    expect(thingsUrl(out.batches[0]!)).toMatch(/^things:\/\/\/json\?data=%5B/);
    expect(THINGS_BATCH).toBe(250);
  });
});

describe('sizes checked before a file is read', () => {
  const text = new TextEncoder().encode('TYPE,CONTENT');
  const zip = writeZip([{ name: 'a.csv', text: 'TYPE,CONTENT' }]);

  it('takes plain files up to what an archive may unpack to', () => {
    expect(() => checkSizes([{ size: ZIP_LIMITS.entryBytes, head: text }])).not.toThrow();
    expect(() =>
      checkSizes([
        { size: ZIP_LIMITS.entryBytes, head: text },
        { size: ZIP_LIMITS.totalBytes - ZIP_LIMITS.entryBytes, head: text },
      ]),
    ).not.toThrow();
  });

  it('refuses one plain file past the limit, or several past the total', () => {
    const tooBig = new ImportError('tooBig');
    expect(() => checkSizes([{ size: ZIP_LIMITS.entryBytes + 1, head: text }])).toThrow(tooBig);
    expect(() =>
      checkSizes([
        { size: ZIP_LIMITS.entryBytes, head: text },
        { size: ZIP_LIMITS.entryBytes, head: text },
        { size: 1, head: text },
      ]),
    ).toThrow(tooBig);
  });

  it('leaves an archive of any size to the unpacking, which stops on its own', () => {
    expect(() => checkSizes([{ size: 4 * 1024 ** 3, head: zip.subarray(0, 8) }])).not.toThrow();
  });
});

describe('zip archives', () => {
  it('reads back what it writes, and reads deflated entries', async () => {
    const files = [
      { name: 'Garden.csv', text: toCsv([['a', 'b']]) },
      { name: 'Café ✓.ics', text: 'BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n' },
    ];
    const bytes = writeZip(files);
    expect(isZip(bytes)).toBe(true);
    const read = await readZip(bytes);
    expect(read.map((each) => [each.name, new TextDecoder().decode(each.bytes)])).toEqual(
      files.map((each) => [each.name, each.text]),
    );
    // A deflated entry, as zip tools write them.
    const text = 'hello hello hello hello';
    const deflated = new Uint8Array(
      await new Response(
        streamOf(new TextEncoder().encode(text)).pipeThrough(new CompressionStream('deflate-raw')),
      ).arrayBuffer(),
    );
    const stored = writeZip([{ name: 'x.txt', text: 'x'.repeat(deflated.length) }]);
    const view = new DataView(stored.buffer);
    // Swap the stored data for the deflated bytes and mark it deflated (method 8).
    stored.set(deflated, 30 + 5);
    view.setUint16(8, 8, true);
    const central = 30 + 5 + deflated.length;
    view.setUint16(central + 10, 8, true);
    const [entry] = await readZip(stored);
    expect(new TextDecoder().decode(entry!.bytes)).toBe(text);
  });

  it('refuses an archive that lies about its offsets, has too many files or inflates too far (audit W4)', async () => {
    const good = writeZip([{ name: 'a.txt', text: 'hello' }]);
    // The central directory pointing past the end.
    const pastEnd = good.slice();
    new DataView(pastEnd.buffer).setUint32(pastEnd.length - 22 + 16, pastEnd.length + 100, true);
    await expect(readZip(pastEnd)).rejects.toThrow('damaged zip archive');
    // An entry whose local header is past the end.
    const badLocal = good.slice();
    const central = 30 + 5 + 5;
    new DataView(badLocal.buffer).setUint32(central + 42, 1_000_000, true);
    await expect(readZip(badLocal)).rejects.toThrow('damaged zip archive');

    const three = writeZip(['a', 'b', 'c'].map((name) => ({ name: `${name}.txt`, text: name })));
    await expect(readZip(three, { ...ZIP_LIMITS, entries: 2 })).rejects.toThrow('too many files');

    // A small deflated entry that expands past the cap, whatever the header says.
    const zeros = new Uint8Array(100_000);
    const deflated = new Uint8Array(
      await new Response(
        streamOf(zeros).pipeThrough(new CompressionStream('deflate-raw')),
      ).arrayBuffer(),
    );
    const bomb = writeZip([{ name: 'z.bin', text: 'x'.repeat(deflated.length) }]);
    const view = new DataView(bomb.buffer);
    bomb.set(deflated, 30 + 5);
    view.setUint16(8, 8, true);
    view.setUint16(30 + 5 + deflated.length + 10, 8, true);
    await expect(readZip(bomb, { ...ZIP_LIMITS, entryBytes: 10_000 })).rejects.toThrow('too large');
    expect((await readZip(bomb))[0]!.bytes.length).toBe(100_000);
  });
});

describe('merging or replacing', () => {
  const plan = (): ImportPlan => ({
    source: 'googleTasks',
    lists: [{ key: 'g', name: 'Garden' }],
    tasks: [
      { key: 't', listKey: 'g', title: 'New one', status: 'open', priority: 0, tags: ['yard'] },
    ],
    notes: {},
  });
  const current = () => {
    const ctx = testContext();
    let ws = createWorkspace(ctx);
    const garden = createList(ctx, ws, { name: 'Garden', color: '#336699' });
    ws = garden.workspace;
    ws = createTask(ctx, ws, { title: 'Old one', listId: garden.list.id }).workspace;
    ws = createTask(ctx, ws, { title: 'Loose', listId: inboxList(ws).id }).workspace;
    ws = createTag(ctx, ws, 'yard').workspace;
    return { ctx, ws };
  };
  const live = (ws: ReturnType<typeof createWorkspace>) => ({
    lists: ws.entities.lists
      .filter((each) => !each.deletedAt && !each.isInbox)
      .map((each) => each.name),
    tasks: ws.entities.tasks
      .filter((each) => !each.deletedAt)
      .map((each) => each.title)
      .sort(),
    tags: ws.entities.tags.filter((each) => !each.deletedAt).length,
  });

  it('merging never goes into a same-named list that is archived or only shown to me', () => {
    // 2026-12-25 review: the name alone picked the list, so a file put its tasks in a list
    // someone shares with me to look at, or out of sight in an archived one.
    const { ctx, ws } = current();
    const garden = ws.entities.lists.find((each) => each.name === 'Garden')!;
    const inList = (out: ReturnType<typeof applyImport>, id: string) =>
      out.workspace.entities.tasks.filter((each) => each.listId === id).map((each) => each.title);
    const archived = {
      ...ws,
      entities: {
        ...ws.entities,
        lists: ws.entities.lists.map((each) =>
          each.id === garden.id ? { ...each, archived: true } : each,
        ),
      },
    };
    const theirs = {
      ...ws,
      entities: {
        ...ws.entities,
        lists: ws.entities.lists.map((each) =>
          each.id === garden.id
            ? { ...each, ownerId: '01JBSOMEONEELSE00000000000', visibility: 'shared' as const }
            : each,
        ),
      },
    };
    for (const held of [archived, theirs]) {
      const out = applyImport(ctx, held, plan(), { mode: 'merge', intoSameNamed: true });
      expect(inList(out, garden.id)).toEqual(['Old one']);
      expect(live(out.workspace).lists).toEqual(['Garden', 'Garden']);
    }
  });

  it('reads a priority or time zone that is no such thing as none, not as a broken file', () => {
    const todoist = parseTodoist(
      [
        {
          name: 'Garden.csv',
          text: 'TYPE,CONTENT,PRIORITY\ntask,Water,constructor\ntask,Weed,__proto__\n',
        },
      ],
      { readDate: reader() },
    );
    expect(todoist.tasks.map((each) => each.priority)).toEqual([0, 0]);
    const outlook = parseOutlook(
      { name: 'Tasks.csv', text: 'Subject,Priority\nWater,toString\n' },
      { timeZone: 'UTC' },
    );
    const ticktick = parseTickTick(
      'Folder Name,List Name,Title,Priority,Timezone,Start Date,Is All Day\n,Garden,Water,valueOf,Not/AZone,2026-11-24T10:00:00+0000,false\n',
      { timeZone: 'UTC' },
    );
    expect(ticktick.tasks.map((each) => [each.priority, each.schedule?.start])).toEqual([
      [0, '2026-11-24T10:00'],
    ]);
    expect(outlook.tasks.map((each) => each.priority)).toEqual([0]);
  });

  it('merging keeps what is here, and can go into the list of the same name', () => {
    const { ctx, ws } = current();
    const out = applyImport(ctx, ws, plan(), { mode: 'merge', intoSameNamed: true });
    expect(live(out.workspace)).toEqual({
      lists: ['Garden'],
      tasks: ['Loose', 'New one', 'Old one'],
      tags: 1,
    });
    expect(out.trashed).toEqual({ lists: 0, tasks: 0, tags: 0 });
  });

  it('replacing puts my lists, the Mess Drawer and my tags in the Trash first', () => {
    const { ctx, ws } = current();
    expect(replaceable(ws, ctx.userId)).toMatchObject({ lists: [{ name: 'Garden' }] });
    const out = applyImport(ctx, ws, plan(), { mode: 'replace', intoSameNamed: true });
    expect(live(out.workspace)).toEqual({ lists: ['Garden'], tasks: ['New one'], tags: 1 });
    expect(out.trashed).toEqual({ lists: 1, tasks: 2, tags: 1 });
    // Trashed, not gone: the old ones are still there to restore.
    expect(
      out.workspace.entities.tasks.find((each) => each.title === 'Old one')?.deletedAt,
    ).not.toBeNull();
  });
});

describe('landing as the other app meant it', () => {
  it('closes what is open under a closed task, keeps when it was made, and titles the untitled', () => {
    const plan: ImportPlan = {
      source: 'ticktick',
      lists: [{ key: 'l', name: 'Trip' }],
      tasks: [
        {
          key: 'p',
          listKey: 'l',
          title: 'Pack',
          status: 'done',
          completedAt: '2026-05-02T10:00:00.000Z',
          priority: 0,
          createdAt: '2024-03-01T08:30:00.000Z',
        },
        { key: 'p.0', listKey: 'l', parentKey: 'p', title: 'Gloves', status: 'open', priority: 0 },
        {
          key: 'p.0.0',
          listKey: 'l',
          parentKey: 'p.0',
          title: 'Left one',
          status: 'open',
          priority: 0,
        },
        {
          key: 'x',
          listKey: 'l',
          title: '',
          notes: '\n  Call the cabin\nabout keys',
          status: 'open',
          priority: 0,
        },
        { key: 'y', listKey: 'l', title: ' ', status: 'open', priority: 0 },
        {
          key: 'z',
          listKey: 'l',
          title: '',
          notes: '- [x] Realtor questions\n- [ ] Siding',
          status: 'open',
          priority: 0,
        },
      ],
      notes: {},
    };
    expect(planSummary(plan)).toMatchObject({ open: 3, closed: 3 });
    const { task } = landed(plan);
    expect(task('Gloves')).toMatchObject({
      status: 'done',
      completedAt: '2026-05-02T10:00:00.000Z',
    });
    expect(task('Left one').status).toBe('done');
    expect(task('Pack').createdAt).toBe('2024-03-01T08:30:00.000Z');
    expect(task('Call the cabin').status).toBe('open');
    expect(task('Untitled').status).toBe('open');
    expect(task('Realtor questions').notes).toContain('- [ ] Siding');
  });
});

// A task from a newer phone, or written through the API, can name a zone this browser does not
// know. Every export with times in it threw on that one task, so nothing could be taken out
// (2026-12-24 review).
describe('a time zone this device does not know', () => {
  it('does not stop an export: the time is written as this device reads it', () => {
    const ctx = testContext();
    let ws = createWorkspace(ctx);
    const made = createTask(ctx, ws, { title: 'Call the lander', listId: inboxList(ws).id });
    ws = updateTask(ctx, made.workspace, made.task.id, {
      schedule: { start: '2026-11-02T09:30', end: null, allDay: false, timeZone: 'Mars/Phobos' },
    });
    for (const target of EXPORT_TARGETS) {
      expect(() => exportFor(target, ws, null), target).not.toThrow();
    }
    const ical = exportFor('ical', ws, null);
    expect(ical.kind === 'files' && ical.files[0]!.text).toContain('Call the lander');
    // What is kept is not changed by exporting it.
    expect(ws.entities.tasks[0]!.schedule!.timeZone).toBe('Mars/Phobos');
  });
});

// 2026-12-25 review: what a file made to hurt, or just a very big one, did to the import.
describe('files that are huge or wrong on purpose', () => {
  const bare = (tasks: ImportPlan['tasks']): ImportPlan => ({
    source: 'ical',
    lists: [{ key: 'L', name: 'Long', inbox: false }],
    tasks,
    notes: {},
  });
  const one = (key: string, parentKey: string | null = null): ImportPlan['tasks'][number] => ({
    key,
    listKey: 'L',
    parentKey,
    title: key,
    status: 'open',
    priority: 0,
  });

  it('a chain of subtasks thousands deep, leaf first, is summed up and lands without a crash', () => {
    const deep = 30_000;
    const tasks = Array.from({ length: deep }, (_, index) =>
      one(`t${deep - index}`, index === deep - 1 ? null : `t${deep - index - 1}`),
    );
    expect(planSummary(bare(tasks)).notes.tooDeep).toBe(deep - 1 - 5);
    expect(landed(bare(tasks.slice(-200))).ws.entities.tasks.length).toBeGreaterThanOrEqual(200);
  });

  it('many tasks in one list land in their order, in seconds', () => {
    const count = 10000;
    const ctx = testContext();
    const began = performance.now();
    const out = applyImport(
      ctx,
      createWorkspace(ctx),
      bare(Array.from({ length: count }, (_, index) => one(`t${index}`))),
      { intoSameNamed: true },
    );
    const took = performance.now() - began;
    const titles = out.workspace.entities.tasks
      .filter((each) => each.title.startsWith('t'))
      .sort((a, b) => (a.order < b.order ? -1 : a.order > b.order ? 1 : 0))
      .map((each) => each.title);
    expect(titles).toHaveLength(count);
    expect(titles.slice(0, 3)).toEqual(['t0', 't1', 't2']);
    expect(titles.at(-1)).toBe(`t${count - 1}`);
    expect(took).toBeLessThan(8000);
  });

  it('a cell of unfinished attachment marks is read at once', () => {
    const plan = bare([]);
    const began = performance.now();
    withoutAttachments(plan, '!['.repeat(60_000));
    withoutAttachments(plan, '[[file {'.repeat(20_000));
    expect(performance.now() - began).toBeLessThan(1500);
    expect(withoutAttachments(plan, '![image](0123456789abcdef01234567/receipt.jpg)')).toBe(
      '📎 receipt.jpg (attachment not imported)',
    );
  });

  it('a date that is on no calendar comes in as no date, and a title of megabytes is cut', () => {
    const impossible = {
      ...one('odd'),
      title: 'x'.repeat(50_000),
      schedule: { start: '2026-13-45', end: null, allDay: true, timeZone: 'UTC' },
      due: { at: '2026-02-31T25:61', allDay: false, timeZone: 'UTC' },
    };
    const fine = {
      ...one('fine'),
      schedule: { start: '2026-02-28T09:30', end: null, allDay: false, timeZone: 'UTC' },
    };
    const { ws, task } = landed(bare([impossible, fine] as ImportPlan['tasks']));
    const odd = ws.entities.tasks.find((each) => each.title.startsWith('xxx'))!;
    expect(odd.schedule).toBeNull();
    expect(odd.due).toBeNull();
    expect(odd.title.length).toBeLessThanOrEqual(1000);
    expect(task('fine').schedule?.start).toBe('2026-02-28T09:30');
  });
});
