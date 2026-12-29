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
import { button, field, SERVER_IN_APP, tap } from './app';

const APP = 'com.pecklist.app';
const PERMISSION = 'android.permission.ACCESS_LOCAL_NETWORK';

/** A button of Android's own permission dialog. */
const answer = (which: 'allow' | 'deny') =>
  browser.$(`//*[@resource-id="com.android.permissioncontroller:id/permission_${which}_button"]`);

/** The connect page's notice, by a part of its words (text or description, as the WebView has it). */
const refusedNotice = () =>
  browser.$(
    '//*[contains(@text, "Android is keeping PeckList") or contains(@content-desc, "Android is keeping PeckList")]',
  );

describe('the Android app and a server on the local network', () => {
  before(async function () {
    const api = Number((browser.capabilities as { deviceApiLevel?: number }).deviceApiLevel ?? 0);
    if (api < 37) return this.skip();
    await browser.execute('mobile: changePermissions', {
      permissions: PERMISSION,
      appPackage: APP,
      action: 'revoke',
    });
    // Taking a permission away ends the app: open it again.
    await browser.terminateApp(APP);
    await browser.activateApp(APP);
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
});
