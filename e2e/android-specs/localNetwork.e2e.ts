// Android 17 keeps an app that targets it off the local network until the person allows it, and
// most PeckList servers are on one (the emulator's host, 10.0.2.2, is too). The app asks when such
// an address is entered; refused, the connect page says why and offers to ask again
// (LocalNetwork.java). Appium grants every permission when it installs the app, so this one is
// taken back first: a person's phone starts without it.
//
// Android 16 and earlier have no such permission, and the emulator in CI is Android 16 (its move to
// 17 is held up by the date picker's sheet, docs/development/android.md), so there this is skipped.
// It passed on the Android 17 image three times on 2026-12-28.
import { browser, expect } from '@wdio/globals';
import { button, field, SERVER_IN_APP, tap, withText } from './app';

const APP = 'com.pecklist.app';
const PERMISSION = 'android.permission.ACCESS_LOCAL_NETWORK';

/**
 * A button of Android's own permission dialog. After one no, the "Don't allow" button is another
 * one (permission_deny_and_dont_ask_again_button): either.
 */
const answer = (which: 'allow' | 'deny') =>
  browser.$(
    `//*[starts-with(@resource-id, "com.android.permissioncontroller:id/permission_${which}")]`,
  );

/** The connect page's notice, by a part of its words (text or description, as the WebView has it). */
const refusedNotice = () =>
  browser.$(
    '//*[contains(@text, "Android is keeping PeckList") or contains(@content-desc, "Android is keeping PeckList")]',
  );

/**
 * Take the permission back and open the app again. The app is closed first: taking a permission
 * from a running app ends it a moment later, which once took the newly opened app and its
 * question with it, so the answer went nowhere and Android asked again (2026-12-29).
 */
async function startWithoutIt(): Promise<void> {
  await browser.terminateApp(APP);
  await browser.execute('mobile: changePermissions', {
    permissions: PERMISSION,
    appPackage: APP,
    action: 'revoke',
  });
  await browser.activateApp(APP);
}

describe('the Android app and a server on the local network', () => {
  before(async function () {
    const api = Number((browser.capabilities as { deviceApiLevel?: number }).deviceApiLevel ?? 0);
    if (api < 37) return this.skip();
    await startWithoutIt();
  });

  it('asks before reaching the server, says why when refused, and goes on once allowed', async () => {
    const address = field('Server address');
    await address.waitForDisplayed({ timeout: 60_000 });
    await address.setValue(SERVER_IN_APP);
    await tap(button('Connect'));

    await tap(answer('deny'));
    await expect(refusedNotice()).toBeDisplayed({ wait: 15_000 });

    await tap(button('Allow access'));
    await tap(answer('allow'));
    // Reached: the next thing said is that it is plain http.
    await expect(button('Connect anyway')).toBeDisplayed({ wait: 30_000 });
  });

  it('asks at the start when the server was chosen before, and loads it once allowed', async () => {
    // What an update finds: a local server already saved, and no permission yet.
    await tap(button('Connect anyway'));
    await expect(withText('Sign in to PeckList')).toBeDisplayed({ wait: 30_000 });
    await startWithoutIt();

    await tap(answer('allow'));
    await expect(withText('Sign in to PeckList')).toBeDisplayed({ wait: 30_000 });
  });

  it('refused at the start, says why; and opens settings once Android stops asking', async () => {
    await startWithoutIt();
    await tap(answer('deny'));
    await expect(withText('Local network access is off')).toBeDisplayed({ wait: 30_000 });

    // Allow access asks through Android while Android still will (a no each time), then opens
    // the app's settings: never straight after a no.
    for (let asked = 0; asked < 3; asked++) {
      await tap(button('Allow access'));
      const deny = answer('deny');
      const asking = await deny.waitForExist({ timeout: 8_000 }).then(
        () => true,
        () => false,
      );
      if (!asking) break;
      await deny.click();
      await expect(withText('Local network access is off')).toBeDisplayed({ wait: 15_000 });
    }
    await browser.waitUntil(async () => (await browser.getCurrentPackage()).includes('settings'), {
      timeout: 15_000,
      timeoutMsg: "the app's settings did not open",
    });
  });
});
