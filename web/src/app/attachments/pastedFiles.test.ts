import { describe, expect, it } from 'vitest';
import { filesToAttach, inTextField, namePasted } from './pastedFiles.ts';

// Tuesday, Dec 1 2026, 14:30:05 local time: the clock is pinned, never the real date.
const NOW = new Date(2026, 11, 1, 14, 30, 5);

/** What a paste's clipboardData holds, as far as filesToAttach reads it. */
function clipboard(
  files: File[],
  types: string[],
  items: { kind: string; getAsFile: () => File | null }[] = [],
) {
  return { files, types, items } as unknown as DataTransfer;
}

const screenshot = () => new File(['png'], 'image.png', { type: 'image/png' });

describe('pasted files (Ben, 2026-12-01)', () => {
  it('names a picture straight from the clipboard by the time, with its type’s extension', () => {
    expect(namePasted(screenshot(), NOW).name).toBe('Pasted image 2026-12-01 143005.png');
    expect(namePasted(new File(['j'], 'image.jpeg', { type: 'image/jpeg' }), NOW).name).toBe(
      'Pasted image 2026-12-01 143005.jpg',
    );
    expect(namePasted(new File(['w'], '', { type: 'image/webp' }), NOW).name).toBe(
      'Pasted image 2026-12-01 143005.webp',
    );
    const named = namePasted(screenshot(), NOW);
    expect(named.type).toBe('image/png');
    expect(named.size).toBe(3);
  });

  it('keeps a file’s own name', () => {
    const own = new File(['x'], 'Fence quote.png', { type: 'image/png' });
    expect(namePasted(own, NOW)).toBe(own);
    const pdf = new File(['x'], 'image.pdf', { type: 'application/pdf' });
    expect(namePasted(pdf, NOW).name).toBe('image.pdf');
  });

  it('lets plain text win in a text box, and files attach everywhere else', () => {
    const both = clipboard([screenshot()], ['text/plain', 'Files']);
    expect(filesToAttach(both, true, NOW)).toEqual([]);
    expect(filesToAttach(both, false, NOW).map((file) => file.name)).toEqual([
      'Pasted image 2026-12-01 143005.png',
    ]);
    // A snipped screenshot, or a browser's "Copy image" (HTML but no plain text), in a text box.
    const picture = clipboard([screenshot()], ['text/html', 'Files']);
    expect(filesToAttach(picture, true, NOW)).toHaveLength(1);
  });

  it('attaches nothing for text alone, or without clipboard data', () => {
    expect(filesToAttach(clipboard([], ['text/plain']), false, NOW)).toEqual([]);
    expect(filesToAttach(null, false, NOW)).toEqual([]);
  });

  it('reads a picture listed only among the items', () => {
    const data = clipboard(
      [],
      ['Files'],
      [
        { kind: 'string', getAsFile: () => null },
        { kind: 'file', getAsFile: screenshot },
      ],
    );
    expect(filesToAttach(data, false, NOW).map((file) => file.name)).toEqual([
      'Pasted image 2026-12-01 143005.png',
    ]);
  });

  it('knows a text box: fields and the notes editor, not buttons', () => {
    const box = document.createElement('div');
    box.innerHTML =
      '<input id="a"><textarea id="b"></textarea><div contenteditable="true"><p id="c"></p></div>' +
      '<div contenteditable="false"><span id="d"></span></div><button id="e"></button>';
    const by = (id: string) => box.querySelector(`#${id}`);
    expect([by('a'), by('b'), by('c')].map(inTextField)).toEqual([true, true, true]);
    expect([by('d'), by('e'), null].map(inTextField)).toEqual([false, false, false]);
  });
});
