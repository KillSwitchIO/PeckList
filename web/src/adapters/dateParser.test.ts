import * as de from 'chrono-node/de';
import * as es from 'chrono-node/es';
import * as fr from 'chrono-node/fr';
import { describe, expect, it } from 'vitest';
import type { DateParser } from '../ports/dateParser.ts';
import { createChronoDateParser } from './chrono-date-parser.ts';
import { loadDateParser, loadLocaleDateParser } from './chrono-locales.ts';
import { describeDateParserContract } from './dateParser.contract.ts';

const german = createChronoDateParser({ language: 'de', casual: de.casual });
const spanish = createChronoDateParser({ language: 'es', casual: es.casual });
const french = createChronoDateParser({ language: 'fr', casual: fr.casual });

describeDateParserContract('chrono-node', createChronoDateParser());
// English is read whatever the language (PL-148), so each localized parser passes the same contract.
describeDateParserContract('chrono-node, German', german);
describeDateParserContract('chrono-node, Spanish', spanish);
describeDateParserContract('chrono-node, French', french);

// Wednesday, Oct 21 2026, 10:00 local time.
const REFERENCE = new Date(2026, 9, 21, 10, 0);

const read = (parser: DateParser, text: string) =>
  parser.find(text, REFERENCE).map(({ index, length, start, end }) => ({
    text: text.slice(index, index + length),
    start,
    end,
  }));

describe('chrono-node in the app language (PL-148)', () => {
  it('reads a day and a time in each language', () => {
    expect(read(german, 'Arzt morgen 15 Uhr')).toEqual([
      { text: 'morgen 15 Uhr', start: { date: '2026-10-22', time: '15:00' }, end: null },
    ]);
    expect(read(spanish, 'Médico mañana a las 15:00')).toEqual([
      { text: 'mañana a las 15:00', start: { date: '2026-10-22', time: '15:00' }, end: null },
    ]);
    expect(read(french, 'Médecin demain 15h')).toEqual([
      { text: 'demain 15h', start: { date: '2026-10-22', time: '15:00' }, end: null },
    ]);
  });

  it('keeps the longer of two overlapping readings, so English still reads whole', () => {
    // German chrono sees only "3pm" here; English's "tomorrow 3pm" is longer and wins.
    expect(read(german, 'Call tomorrow 3pm')).toEqual([
      { text: 'tomorrow 3pm', start: { date: '2026-10-22', time: '15:00' }, end: null },
    ]);
  });

  it('reads the day after tomorrow, which chrono reads as tomorrow', () => {
    expect(read(spanish, 'pasado mañana a las 10')[0]).toMatchObject({
      text: 'pasado mañana a las 10',
      start: { date: '2026-10-23', time: '10:00' },
    });
    expect(read(french, 'après-demain')[0]).toMatchObject({
      text: 'après-demain',
      start: { date: '2026-10-23', time: null },
    });
  });

  it('reads both ends of a range of weekdays', () => {
    const week = {
      start: { date: '2026-10-26', time: null },
      end: { date: '2026-10-30', time: null },
    };
    expect(read(german, 'Montag bis Freitag')).toEqual([{ text: 'Montag bis Freitag', ...week }]);
    expect(read(german, 'Montag - Freitag')).toEqual([{ text: 'Montag - Freitag', ...week }]);
    expect(read(spanish, 'de lunes a viernes')).toEqual([{ text: 'de lunes a viernes', ...week }]);
    expect(read(french, 'du lundi au vendredi')).toEqual([
      { text: 'du lundi au vendredi', ...week },
    ]);
    // A range of times on one day is left as it is.
    expect(read(german, '9-11 Uhr')[0]).toMatchObject({
      start: { time: '09:00' },
      end: { time: '11:00' },
    });
  });

  it('takes the words after a time: afternoon, evening and morning, and "heures"', () => {
    expect(read(spanish, 'mañana a las 3 de la tarde')).toEqual([
      {
        text: 'mañana a las 3 de la tarde',
        start: { date: '2026-10-22', time: '15:00' },
        end: null,
      },
    ]);
    expect(read(spanish, 'a las 9 de la mañana')).toHaveLength(1);
    expect(read(spanish, 'a las 9 de la mañana')[0]!.start.time).toBe('09:00');
    expect(read(spanish, 'hoy a las 8 de la noche')[0]!.start.time).toBe('20:00');
    expect(read(french, 'demain 3h de l’après-midi')[0]).toMatchObject({
      text: 'demain 3h de l’après-midi',
      start: { time: '15:00' },
    });
    expect(read(french, 'demain à 15 heures')[0]!.text).toBe('demain à 15 heures');
  });

  it('takes the word before a date, so it leaves the title', () => {
    expect(read(spanish, 'Llamar el viernes')[0]!.text).toBe('el viernes');
    expect(read(spanish, 'Pan a las 17:00')[0]!.text).toBe('a las 17:00');
    expect(read(french, 'Facture le 12 décembre')[0]!.text).toBe('le 12 décembre');
    expect(read(german, 'Urlaub von Montag bis Freitag')[0]!.text).toBe('von Montag bis Freitag');
  });

  it('reads a bare hour as written, as English does; its word makes it the afternoon', () => {
    const time = (parser: DateParser, text: string) => read(parser, text)[0]!.start.time;
    expect(time(createChronoDateParser(), 'tomorrow at 3')).toBe('03:00');
    expect(time(german, 'morgen 3 Uhr')).toBe('03:00');
    expect(time(german, 'morgen 3 Uhr nachmittags')).toBe('15:00');
    expect(time(spanish, 'mañana a las 3')).toBe('03:00');
    expect(time(french, 'demain 3h')).toBe('03:00');
    expect(time(french, 'demain 3h de l’après-midi')).toBe('15:00');
  });

  it('takes a part of the day after a date, which keeps no time (bug sweep)', () => {
    expect(read(german, 'Arzt morgen früh')).toEqual([
      { text: 'morgen früh', start: { date: '2026-10-22', time: null }, end: null },
    ]);
    expect(read(german, 'Anrufen Montag abends')[0]!.text).toBe('Montag abends');
    expect(read(spanish, 'Llamar mañana por la mañana')).toEqual([
      { text: 'mañana por la mañana', start: { date: '2026-10-22', time: null }, end: null },
    ]);
    expect(read(spanish, 'Cena el lunes por la noche')).toEqual([
      { text: 'el lunes por la noche', start: { date: '2026-10-26', time: null }, end: null },
    ]);
    // After a time, the part of the day makes it the afternoon, as "de la tarde" does.
    expect(read(spanish, 'mañana a las 3 por la tarde')).toEqual([
      {
        text: 'mañana a las 3 por la tarde',
        start: { date: '2026-10-22', time: '15:00' },
        end: null,
      },
    ]);
  });

  it('reads "la próxima semana" as a week on, as "next week" is', () => {
    expect(read(spanish, 'Llamar la próxima semana')).toEqual([
      { text: 'la próxima semana', start: { date: '2026-10-28', time: null }, end: null },
    ]);
    expect(read(spanish, 'Llamar la semana que viene')[0]!.start.date).toBe('2026-10-28');
    expect(read(createChronoDateParser(), 'Call next week')[0]!.start.date).toBe('2026-10-28');
  });

  it('reads 12 "de la noche" as 23:59 on that day, and "del mediodía" as afternoon', () => {
    expect(read(spanish, 'Entregar mañana a las 12 de la noche')).toEqual([
      {
        text: 'mañana a las 12 de la noche',
        start: { date: '2026-10-22', time: '23:59' },
        end: null,
      },
    ]);
    expect(read(spanish, 'mañana a las 12 de la tarde')[0]!.start).toEqual({
      date: '2026-10-22',
      time: '12:00',
    });
    expect(read(spanish, 'Comer mañana a las 12 del mediodía')).toEqual([
      {
        text: 'mañana a las 12 del mediodía',
        start: { date: '2026-10-22', time: '12:00' },
        end: null,
      },
    ]);
    // In Spain "las 2 del mediodía" is after lunch: 14:00 (Dev 2).
    expect(read(spanish, 'mañana a las 2 del mediodía')[0]!.start).toEqual({
      date: '2026-10-22',
      time: '14:00',
    });
  });

  it('finds no date inside a word, whatever its letters', () => {
    // German chrono read the "Fr" of "Frühstück" as Friday: its word edges miss "ü".
    expect(read(german, 'Frühstück machen')).toEqual([]);
    expect(read(german, 'Frühjahrsputz')).toEqual([]);
    expect(read(createChronoDateParser(), 'Cafésat')).toEqual([]);
    // A date beside a word still counts.
    expect(read(german, 'Frühstück Freitag')[0]!.text).toBe('Freitag');
  });

  it('leaves a match that ends in a range word joining nothing', () => {
    // chrono-es reads "de 3 a" in "Clase de 3 a 5" as tomorrow 03:00 (Dev 1).
    expect(read(spanish, 'Clase de 3 a 5')).toEqual([]);
  });

  it('reads English alone when no language is given', () => {
    expect(read(createChronoDateParser(), 'Arzt morgen')).toEqual([]);
  });
});

describe('loadDateParser', () => {
  it('loads the language of a tag, and English alone for one quick add does not read', async () => {
    const austrian = await loadDateParser('de-AT');
    expect(austrian.find('morgen', REFERENCE)[0]!.start.date).toBe('2026-10-22');
    const portuguese = await loadDateParser('pt');
    expect(portuguese.find('amanhã', REFERENCE)).toEqual([]);
    expect(portuguese.find('tomorrow', REFERENCE)[0]!.start.date).toBe('2026-10-22');
  });
});
describe('loadLocaleDateParser', () => {
  it('says when the language’s own chrono did not load, and reads English then', async () => {
    const failed = await loadLocaleDateParser('de', () =>
      Promise.reject(new TypeError('Failed to fetch dynamically imported module')),
    );
    expect(failed.complete).toBe(false);
    const now = new Date(2026, 10, 21, 10, 0);
    expect(failed.parser.find('Arzt morgen', now)).toHaveLength(0);
    expect(failed.parser.find('Doctor tomorrow', now)).toHaveLength(1);
    expect((await loadLocaleDateParser('de')).complete).toBe(true);
    expect((await loadLocaleDateParser('en')).complete).toBe(true);
  });
});

describe('chrono-node, two readings of the same words', () => {
  it('takes the one that names a day, then the language’s own', () => {
    // Spanish chrono reads "oct 1" as October 2001; English as October 1st.
    expect(read(spanish, 'oct 1')[0]!.start.date).toBe('2027-10-01');
    // Both name a day: the language's own order wins, day first.
    expect(read(spanish, '12/11')[0]!.start.date).toBe('2026-11-12');
    expect(read(createChronoDateParser(), '12/11')[0]!.start.date).toBe('2026-12-11');
  });
});

describe('chrono-node, four digits after "at" (Ben, 2026-11-30)', () => {
  const english = createChronoDateParser();
  const on = (text: string, reference: Date, parser: DateParser = english) =>
    parser.find(text, reference).map(({ index, length, start }) => ({
      text: text.slice(index, index + length),
      start,
    }));

  it('reads the time in each language, with the date before it, after it, or none', () => {
    expect(read(english, 'Call at 1700 Dec 9th')).toEqual([
      { text: 'at 1700 Dec 9th', start: { date: '2026-12-09', time: '17:00' }, end: null },
    ]);
    expect(read(german, 'Anruf um 1700')[0]!.start).toEqual({ date: '2026-10-21', time: '17:00' });
    expect(read(spanish, 'Llamar a la 0100')[0]).toMatchObject({
      text: 'a la 0100',
      start: { date: '2026-10-22', time: '01:00' },
    });
    expect(read(french, 'Appel à 1700')[0]!.start).toEqual({ date: '2026-10-21', time: '17:00' });
    // English is read in every language.
    expect(read(german, 'Call Dec 9th at 1700')[0]).toMatchObject({
      text: 'Dec 9th at 1700',
      start: { date: '2026-12-09', time: '17:00' },
    });
  });

  it('moves a time alone that has passed to tomorrow, as "at 9am" does', () => {
    expect(read(english, 'at 0900')[0]!.start).toEqual(read(english, 'at 9am')[0]!.start);
    expect(read(english, 'at 0900')[0]!.start).toEqual({ date: '2026-10-22', time: '09:00' });
  });

  it('says a year only when the text writes one, in each language (chip, Dev 1)', () => {
    const said = (parser: DateParser, text: string) => parser.find(text, REFERENCE)[0]?.yearSaid;
    expect(said(german, 'morgen um 9.26')).toBe(false);
    expect(said(spanish, 'mañana a las 9.26')).toBe(false);
    expect(said(french, 'demain à 9.26')).toBe(false);
    expect(said(german, 'morgen um 2026')).toBe(false);
    expect(said(german, '9. Dezember 2026')).toBe(true);
    expect(said(spanish, '9 de diciembre de 2026')).toBe(true);
  });

  it('keeps the no-year rule: this year from today on, else next year', () => {
    // Wednesday, Dec 30 2026, 18:00.
    const late = new Date(2026, 11, 30, 18, 0);
    expect(on('Jan 5 at 0930', late)[0]!.start).toEqual({ date: '2027-01-05', time: '09:30' });
    expect(on('Dec 9th 1700', late)[0]!.start).toEqual({ date: '2027-12-09', time: '17:00' });
    // Today's own date stays today even with its hour gone, as "dec 30 at 9am" does.
    expect(on('Dec 30 at 0900', late)[0]!.start).toEqual({ date: '2026-12-30', time: '09:00' });
    expect(on('Dec 30 1700', late)[0]!.start).toEqual({ date: '2026-12-30', time: '17:00' });
  });

  it('leaves digits that are not a time as words', () => {
    expect(read(english, 'Call Dec 9 at 2400')).toEqual([
      { text: 'Dec 9', start: { date: '2026-12-09', time: null }, end: null },
    ]);
    expect(read(english, 'Call Dec 9 at 1760')[0]!.text).toBe('Dec 9');
    expect(read(english, 'Call at 2400')).toEqual([]);
  });

  it('never gives a year centuries back', () => {
    // Not a time either: the year is left out of the date, so it stays in the title.
    expect(read(english, 'Call Dec 9 1965')).toEqual([
      { text: 'Dec 9', start: { date: '2026-12-09', time: null }, end: null },
    ]);
    expect(read(english, 'Call Dec 9th, 1700')[0]!.start).toEqual({
      date: '2026-12-09',
      time: '17:00',
    });
    // Year first, as chrono reads "1700 Dec 9": the same, and "at" goes with the time.
    expect(read(english, 'Call 1700 Dec 9')).toEqual([
      { text: '1700 Dec 9', start: { date: '2026-12-09', time: '17:00' }, end: null },
    ]);
    expect(read(english, 'Call at 1700 Dec 9')).toEqual([
      { text: 'at 1700 Dec 9', start: { date: '2026-12-09', time: '17:00' }, end: null },
    ]);
    // From 20:00 the digits are a year from 2000 on too ("2030 Dec 9"): after "at", only the time.
    expect(read(english, 'Call at 2030 Dec 9')).toEqual([
      { text: 'at 2030 Dec 9', start: { date: '2026-12-09', time: '20:30' }, end: null },
    ]);
    expect(read(english, 'at 2359 Oct 1')[0]!.start).toEqual({ date: '2027-10-01', time: '23:59' });
    // A range, with the year said on its end (chrono implies it on the start): the no-year rule
    // for the range as one, so one still reaching today stays this year (Dev 1's review).
    expect(read(english, 'Call Dec 9 - Dec 12 1700')).toEqual([
      {
        text: 'Dec 9 - Dec 12',
        start: { date: '2026-12-09', time: null },
        end: { date: '2026-12-12', time: null },
      },
    ]);
    expect(read(english, 'Oct 20 - Oct 22 1700')[0]!.end!.date).toBe('2026-10-22');
    expect(read(english, 'Oct 10 - Oct 12 1700')[0]!.start.date).toBe('2027-10-10');
    // Digits inside the date or beside a time already said stay in it, on this year.
    expect(read(english, '12/9/1700')[0]).toMatchObject({
      text: '12/9/1700',
      start: { date: '2026-12-09', time: null },
    });
    expect(read(english, '1700-12-09')[0]!.start).toEqual({ date: '2026-12-09', time: null });
    expect(read(english, 'Dec 9th 1700 at 5pm')[0]!.start).toEqual({
      date: '2026-12-09',
      time: '17:00',
    });
    // A month with no day is not read, so the digits are not made a time on an implied 1st.
    expect(read(english, 'Call Dec 1700')).toEqual([]);
    expect(read(english, 'Call Sept 1752')).toEqual([]);
    // A year said from 2000 on is kept, past or not.
    expect(read(english, 'Dec 9 2025')[0]!.start).toEqual({ date: '2025-12-09', time: null });
  });
});
