// The app starts with no server once it has loaded from one (Ben: it must run with no server).
// Its service worker has the web app cached; a start with the network off must get it from there,
// not the "Can't reach your server" page. It did not (QA, 2026-12-04): with the worker not yet
// running, the WebView sent the start's request to the network as well, a connection refused
// failed the page before the worker answered, and the app showed the offline page (StartRetry.java).
//
// A service worker needs a secure page, and plain http counts only on localhost: the app connects
// to http://localhost:8080, which adb reverse takes to the server. Taking the reverse away then
// refuses the app's connections at once, as a phone with no network does.
import { browser, expect } from '@wdio/globals';
import { reverse, unreverse } from './adb';
import { allowBackground, button, field, heading, PASSWORD, tap, withText } from './app';

const PORT = 8080;
const user = `ola${Date.now().toString(36)}`;
const APP = 'com.pecklist.app';

/** Close the app (its process ends, and the worker with it), then open it from the launcher. */
async function coldStart(): Promise<void> {
  await browser.terminateApp(APP);
  await browser.activateApp(APP);
}

describe('the Android app with no server', () => {
  before(() => reverse(PORT));
  after(() => unreverse(PORT));

  it('starts from what it cached, with the network off', async () => {
    const address = field('Server address');
    await address.waitForDisplayed({ timeout: 60_000 });
    await address.setValue(`http://localhost:${PORT}`);
    await tap(button('Connect'));
    await tap(button('Connect anyway'));
    await tap(button('Create an account'));
    await field('Username').setValue(user);
    await field('Password').setValue(PASSWORD);
    await tap(button('Create account'));
    await allowBackground();
    await expect(heading('Today')).toBeDisplayed({ wait: 30_000 });

    // A second start online: the worker installed on the first has the app cached by now.
    await coldStart();
    await expect(heading('Today')).toBeDisplayed({ wait: 30_000 });
    await browser.pause(3_000);

    await unreverse(PORT);
    await coldStart();
    await expect(heading('Today')).toBeDisplayed({ wait: 30_000 });
    expect(await withText("Can't reach your server").isExisting()).toBe(false);
  });
});
