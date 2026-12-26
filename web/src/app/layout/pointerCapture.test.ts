import { describe, expect, it, vi } from 'vitest';
import { capturePointer } from './pointerCapture.ts';

describe('capturing a pointer for a drag', () => {
  it('asks the element for the pointer', () => {
    const setPointerCapture = vi.fn();
    capturePointer({ setPointerCapture } as unknown as Element, 7);
    expect(setPointerCapture).toHaveBeenCalledWith(7);
  });

  it('goes on when the browser refuses a pointer that has lifted', () => {
    const element = {
      setPointerCapture: () => {
        throw new DOMException(
          'No active pointer with the given id (7) is found.',
          'NotFoundError',
        );
      },
    } as unknown as Element;
    expect(() => capturePointer(element, 7)).not.toThrow();
  });

  it('goes on where there is no pointer capture at all', () => {
    expect(() => capturePointer({} as Element, 7)).not.toThrow();
  });
});
