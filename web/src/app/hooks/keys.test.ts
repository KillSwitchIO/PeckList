import type { KeyboardEvent } from 'react';
import { describe, expect, it } from 'vitest';
import { isEnter } from './keys.ts';

const press = (key: string, isComposing = false, keyCode = 13) =>
  ({ key, keyCode, nativeEvent: { isComposing } }) as unknown as KeyboardEvent;

describe('Return pressed to act', () => {
  it('is Return on its own', () => {
    expect(isEnter(press('Enter'))).toBe(true);
    expect(isEnter(press('a', false, 65))).toBe(false);
  });

  // Typing Japanese, Return picks the word: it added the task with half of it (2026-12-24 review).
  it('is not the Return that confirms a word being composed', () => {
    expect(isEnter(press('Enter', true))).toBe(false);
    // Safari: the composition has just ended, and only the key code says so.
    expect(isEnter(press('Enter', false, 229))).toBe(false);
  });
});
