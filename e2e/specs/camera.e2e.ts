import { $, browser, expect } from '@wdio/globals';

// The camera button in real browsers (Ben, 2026-12-01), with the browser's fake camera
// (wdio.conf.ts): the live picture, the camera stopping at the shot and on Escape, and the photo
// attached. XPath and CSS only, as in smoke.e2e.ts.

const camera = "//button[@aria-label='Take a photo']";
const dialog = "//div[@role='dialog'][.//h2[normalize-space()='Take a photo']]";
const shutter = `${dialog}//button[normalize-space()='Take photo'][not(@disabled)]`;

/** Adds `typed` in the Inbox and opens it, by its title once quick add has read any date out. */
async function openNewTask(typed: string, title = typed) {
  await browser.url('/inbox');
  const input = $("//textarea[starts-with(@placeholder, 'Add task')][not(@aria-hidden)]");
  await input.click();
  await input.setValue(typed);
  await browser.keys('Enter');
  await $(`//*[@aria-label='Open ${title}']`).click();
  await expect($("//section[@aria-label='Task details']")).toBeDisplayed();
}

/** Waits until nothing on the page is moving (the phone's details slide in), as drag.e2e.ts does. */
const settled = () =>
  browser.waitUntil(
    () =>
      browser.execute(() =>
        document
          .getAnimations()
          .every(
            (each) =>
              each.playState !== 'running' || each.effect?.getTiming().iterations === Infinity,
          ),
      ),
    { timeoutMsg: 'the page kept moving' },
  );

/** The preview's stream, kept on the page to look at after the dialog lets it go. */
async function holdPreview() {
  await expect($(shutter)).toBeDisplayed();
  return browser.execute(() => {
    const video = document.querySelector<HTMLVideoElement>('video[aria-label="Camera preview"]');
    const stream = video?.srcObject as MediaStream | null;
    (window as unknown as { held?: MediaStream | null }).held = stream;
    return { active: stream?.active ?? false, width: video?.videoWidth ?? 0 };
  });
}

/** Whether every track of the held stream has stopped (the camera's light off). */
const heldStopped = () =>
  browser.execute(() => {
    const held = (window as unknown as { held?: MediaStream | null }).held;
    return held ? held.getTracks().every((track) => track.readyState === 'ended') : false;
  });

describe('the camera button (2026-12-01)', () => {
  it('takes a photo, stops the camera at the shot, and attaches it', async () => {
    await openNewTask('Photo of the gate');
    await $(camera).click();
    const preview = await holdPreview();
    expect(preview.active).toBe(true);
    expect(preview.width).toBeGreaterThan(0);

    await $(shutter).click();
    await expect($(`${dialog}//img[@alt='The photo']`)).toBeDisplayed();
    await browser.waitUntil(heldStopped, { timeoutMsg: 'the camera kept running after the shot' });

    await $(`${dialog}//button[normalize-space()='Attach']`).click();
    await expect($(dialog)).not.toBeExisting();
    const tile = $("//*[@role='listitem'][starts-with(@aria-label, 'Photo ')]");
    await expect(tile).toBeDisplayed();
    await expect(tile).toHaveAttribute(
      'aria-label',
      expect.stringMatching(/^Photo \d{4}-\d{2}-\d{2} \d{6}\.jpg, /),
    );
  });

  it('stops the camera when the dialog closes with Escape', async () => {
    await openNewTask('Photo never taken');
    await $(camera).click();
    expect((await holdPreview()).active).toBe(true);
    await browser.keys('Escape');
    await expect($(dialog)).not.toBeExisting();
    await browser.waitUntil(heldStopped, { timeoutMsg: 'the camera kept running after Escape' });
  });

  it('keeps the date whole on a phone, the camera in the paperclip’s quick pick', async () => {
    await browser.setWindowSize(375, 812);
    try {
      // A timed span on one day: the longest common date, which a camera button cut (Dev 1).
      await openNewTask('Photo span tomorrow 9am-11am', 'Photo span');
      const clip = $("//section[@aria-label='Task details']//button[@aria-label='Attach files']");
      await expect(clip).toHaveAttribute('aria-haspopup', 'menu');
      await expect($(camera)).not.toBeExisting();
      // Nothing in the details bar is cut off: the date, its text and every button fit.
      const cut = await browser.execute(() => {
        const bar = document.querySelector('section[aria-label="Task details"] .MuiToolbar-root');
        if (!bar) return ['no bar'];
        const texts = [...bar.querySelectorAll<HTMLElement>('*')].filter(
          (each) => each.children.length === 0 && (each.textContent ?? '').trim() !== '',
        );
        if (!texts.some((each) => /11:00/.test(each.textContent ?? ''))) return ['no date'];
        // A no-wrap line cut short (ellipsis) is wider inside than out.
        return texts
          .filter((each) => each.scrollWidth > each.clientWidth)
          .map((each) => `${each.textContent} ${each.scrollWidth}>${each.clientWidth}`);
      });
      expect(cut).toEqual([]);

      await settled();
      await clip.click();
      const take = $("//li[@role='menuitem'][normalize-space()='Take a photo']");
      await take.waitForDisplayed();
      await settled();
      await take.click();
      expect((await holdPreview()).active).toBe(true);
      await browser.keys('Escape');
      await expect($(dialog)).not.toBeExisting();
      await browser.waitUntil(heldStopped, { timeoutMsg: 'the camera kept running after Escape' });
    } finally {
      await browser.setWindowSize(1400, 900);
    }
  });
});
