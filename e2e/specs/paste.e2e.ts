import { $, $$, browser, expect } from '@wdio/globals';

// Paste attaches everywhere in real browsers (Ben, 2026-12-02): the quick-add bar holds a pasted
// picture for the task it makes, and a picture handed over the way the Android app hands the
// keyboard's (a paste event made by KeyboardFiles' pasteFile) attaches in the notes and the full
// notes editor, with nothing typed into them. XPath and CSS only, as in smoke.e2e.ts.

const addBar = "//textarea[starts-with(@placeholder, 'Add task')][not(@aria-hidden)]";
const details = "//section[@aria-label='Task details']";
const pastedTile = "//*[@role='listitem'][starts-with(@aria-label, 'Pasted image ')]";

/**
 * A paste of a small PNG on the element `css`: the browser's own clipboard event where a page's
 * script may give it files (Chrome); Firefox empties the files of a paste a script makes, so
 * there it is the same event the Android app's keyboard pictures use.
 */
const pastePicture = (css: string) =>
  browser.execute(async (selector) => {
    const canvas = document.createElement('canvas');
    canvas.width = 64;
    canvas.height = 48;
    canvas.getContext('2d')!.fillRect(0, 0, 64, 48);
    const blob = await new Promise<Blob>((done) => canvas.toBlob((b) => done(b!), 'image/png'));
    const file = new File([blob], 'image.png', { type: 'image/png' });
    const data = new DataTransfer();
    data.items.add(file);
    let event: Event = new ClipboardEvent('paste', {
      clipboardData: data,
      bubbles: true,
      cancelable: true,
    });
    const real = ((event as ClipboardEvent).clipboardData?.files.length ?? 0) > 0;
    if (!real) {
      event = new Event('paste', { bubbles: true, cancelable: true });
      Object.defineProperty(event, 'clipboardData', {
        value: { files: [file], items: [], types: ['Files'], getData: () => '' },
      });
    }
    const target = document.querySelector<HTMLElement>(selector)!;
    target.focus();
    target.dispatchEvent(event);
    return real;
  }, css);

/** The keyboard's picture as the Android app hands it over: pasteFile's event, on the focus. */
const keyboardInsert = (css: string) =>
  browser.execute(async (selector) => {
    const canvas = document.createElement('canvas');
    canvas.width = 32;
    canvas.height = 32;
    canvas.getContext('2d')!.fillRect(0, 0, 32, 32);
    const blob = await new Promise<Blob>((done) => canvas.toBlob((b) => done(b!), 'image/png'));
    const target = document.querySelector<HTMLElement>(selector)!;
    target.focus();
    const event = new Event('paste', { bubbles: true, cancelable: true });
    Object.defineProperty(event, 'clipboardData', {
      value: {
        files: [new File([blob], '', { type: 'image/png' })],
        items: [],
        types: ['Files'],
        getData: () => '',
      },
    });
    return { taken: !target.dispatchEvent(event), text: target.textContent ?? '' };
  }, css);

/** Adds `title` in the Inbox and opens it. */
async function openNewTask(title: string) {
  await browser.url('/inbox');
  await $(addBar).click();
  await $(addBar).setValue(title);
  await browser.keys('Enter');
  await $(`//*[@aria-label='Open ${title}']`).click();
  await expect($(details)).toBeDisplayed();
}

describe('paste attaches everywhere (2026-12-02)', () => {
  it('holds a picture pasted in the add bar, then attaches it to the task made', async () => {
    await browser.url('/inbox');
    await $(addBar).click();
    // The bar's row (the field and its buttons): the tile must not change its height.
    const rowHeight = () =>
      browser.execute(
        () =>
          document.querySelector('textarea[data-add-task]')!.parentElement!.parentElement!
            .offsetHeight,
      );
    const before = await rowHeight();
    await pastePicture('textarea[data-add-task]');
    await expect(
      $("//*[@role='group'][starts-with(@aria-label, 'A file to attach: ')]"),
    ).toBeDisplayed();
    expect(await rowHeight()).toBe(before);
    // The tile's x takes a thumb (QA: it was 14 px): points around it, past the drawn button,
    // still reach it, and none reaches past the tile's right edge into the next button.
    const reach = await browser.execute(() => {
      const button = document.querySelector<HTMLElement>('button[aria-label^="Remove the file"]')!;
      const box = button.getBoundingClientRect();
      const hits = (x: number, y: number) =>
        document.elementFromPoint(x, y)?.closest('button') === button;
      const middle = { x: box.left + box.width / 2, y: box.top + box.height / 2 };
      return {
        drawn: [Math.round(box.width), Math.round(box.height)],
        left: hits(box.left - 10, middle.y),
        below: hits(middle.x, box.bottom + 8),
        right: hits(box.right + 2, middle.y),
      };
    });
    expect(reach).toMatchObject({ left: true, below: true, right: false });
    await $(addBar).setValue('Fix the gate');
    await browser.keys('Enter');
    await expect($("//*[@role='group'][contains(@aria-label, 'to attach')]")).not.toBeExisting();
    await $("//*[@aria-label='Open Fix the gate']").click();
    await expect($(`${details}${pastedTile}`)).toBeDisplayed();
  });

  it('attaches the keyboard’s picture in the notes, typing nothing', async () => {
    await openNewTask('Oil the hinge');
    const notes = `section[aria-label="Task details"] [contenteditable="true"]`;
    await $(notes).waitForExist();
    const result = await keyboardInsert(notes);
    expect(result).toEqual({ taken: true, text: '' });
    await expect($(`${details}${pastedTile}`)).toBeDisplayed();
  });

  it('attaches in the full notes editor too', async () => {
    await openNewTask('Paint the fence');
    await $(`${details}//button[@aria-label='Full editor']`).click();
    const editor = '[role="dialog"] [contenteditable="true"]';
    await $(editor).waitForExist();
    expect(await keyboardInsert(editor)).toEqual({ taken: true, text: '' });
    await pastePicture(editor);
    await $("//div[@role='dialog']//button[normalize-space()='Done']").click();
    await expect($$(`${details}${pastedTile}`)).toBeElementsArrayOfSize(2);
  });
});
