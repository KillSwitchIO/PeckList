import { afterEach, describe, expect, it } from 'vitest';
import { START_PATH, startOnToday } from './startPath.ts';

describe('startOnToday', () => {
  afterEach(() => window.history.replaceState(null, '', '/'));

  it('puts Today in a bare root address before the app renders', () => {
    window.history.replaceState(null, '', '/');
    startOnToday();
    expect(window.location.pathname).toBe(START_PATH);
  });

  it('keeps the search, the hash and the history state', () => {
    window.history.replaceState({ from: 'shortcut' }, '', '/?add=milk#top');
    startOnToday();
    expect(window.location.pathname + window.location.search + window.location.hash).toBe(
      '/today?add=milk#top',
    );
    expect(window.history.state).toEqual({ from: 'shortcut' });
  });

  it('leaves any other page as it is', () => {
    for (const path of ['/inbox', '/lists/01J', '/settings/data', '/today']) {
      window.history.replaceState(null, '', path);
      startOnToday();
      expect(window.location.pathname).toBe(path);
    }
  });
});
