// Helpers for the Android specs. The app's pages run in a WebView, which Android exposes to
// UiAutomator as native widgets (a button's label is its text or its content description, a
// field's label its hint), so the specs find everything by what a person sees, with no WebView
// context or chromedriver.
import { browser } from '@wdio/globals';

/** The server under test as the app reaches it (the emulator's name for its host). */
export const SERVER_IN_APP = 'http://10.0.2.2:8080';
export const PASSWORD = 'e2e-password-123';

/** An XPath string literal for any text. */
function literal(text: string): string {
  if (!text.includes('"')) return `"${text}"`;
  if (!text.includes("'")) return `'${text}'`;
  return `concat("${text.split('"').join(`", '"', "`)}")`;
}

/**
 * An XPath test for a widget's name. A control named by its own words has them as its text. One
 * named by a label (aria-label: a row's "Open Water plants", an icon button) has them as its text
 * in the WebView of the API 36 image and as its content description, with no text, in API 37's.
 */
export const named = (text: string) => `(@text=${literal(text)} or @content-desc=${literal(text)})`;
export const namedStarting = (text: string) =>
  `(starts-with(@text, ${literal(text)}) or starts-with(@content-desc, ${literal(text)}))`;

export const button = (text: string) => browser.$(`//android.widget.Button[${named(text)}]`);
export const buttonStarting = (text: string) =>
  browser.$(`//android.widget.Button[${namedStarting(text)}]`);
export const checkbox = (text: string) => browser.$(`//android.widget.CheckBox[${named(text)}]`);
/**
 * A button that is pressed or not (aria-pressed: a quick pick in the date picker), by its name
 * alone: the API 36 image's WebView calls it a ToggleButton, and API 37's something else. Its
 * name is its label, not the words it shows ("Next week" shows a date), so nothing else has it.
 */
export const toggle = (text: string) => browser.$(`//*[${named(text)}]`);
export const menuItem = (text: string) => browser.$(`//android.view.MenuItem[${named(text)}]`);
export const withText = (text: string) => browser.$(`//*[${named(text)}]`);
/** A page's heading (the bottom bar has a button of the same name). */
export const heading = (text: string) =>
  browser.$(`//android.widget.TextView[@text=${literal(text)}]`);
/** The account button (its label grows a "1 new notification" when there is one). */
export const account = (user: string) => buttonStarting(`Account: ${user}`);

/**
 * A button inside the open task's details, waiting for them to be open first. The list behind
 * has buttons of the same names (a row's start date).
 */
export async function detailsButton(text: string): Promise<ChainablePromiseElement> {
  // Open: the section by its name where the tree has it (the API 36 image's WebView), and its
  // Close button either way (API 37's leaves a named section out of the tree).
  await browser
    .$(`(//*[${named('Task details')}] | //android.widget.Button[${named('Close')}])[1]`)
    .waitForExist();
  // The details come after the list in the page, so theirs is the last button of that name.
  return browser.$(`(//android.widget.Button[${namedStarting(text)}])[last()]`);
}

/** A widget's name as a person reads it: its text, or its content description (see `named`). */
export async function nameOf(element: WebdriverIO.Element): Promise<string> {
  return (await element.getText()) || ((await element.getAttribute('content-desc')) ?? '');
}
/**
 * A text field by the start of its label (the add field's label names the list it adds to). The
 * WebView in the system image names a field by its hint. WebView 157 and later (updated from the
 * Play Store) leave the hint empty, and a field with a visible label then comes right after that
 * label's own node; a field with no visible label (quick add) can't be found there.
 */
export const field = (label: string) =>
  browser.$(
    `//android.widget.EditText[starts-with(@hint, ${literal(label)})]` +
      ` | //*[not(self::android.widget.EditText)][starts-with(@text, ${literal(label)})]` +
      `/following::android.widget.EditText[1]`,
  );

/**
 * Wait for an element to show and stop moving, then tap it. The page's own CSS transitions (a menu
 * growing open) still run with Android's animations off, and a tap taken mid-way lands on whatever
 * is under the element's old place.
 */
export async function tap(target: ChainablePromiseElement | WebdriverIO.Element): Promise<void> {
  const element: WebdriverIO.Element = await target;
  await element.waitForDisplayed();
  let last = '';
  await browser.waitUntil(
    async () => {
      const now = JSON.stringify([await element.getLocation(), await element.getSize()]);
      const still = now === last;
      last = now;
      return still;
    },
    { interval: 150, timeoutMsg: 'it kept moving' },
  );
  await element.click();
}

type ChainablePromiseElement = ReturnType<typeof browser.$>;

/**
 * Types `value` into a field and makes sure it stayed. In a Custom Tab, a field filled while the
 * page still settles can come back empty (CI: the provider's user field lost "amy", so its form
 * refused to submit), so it is read back and typed again, up to three times.
 */
export async function fill(
  target: ChainablePromiseElement | WebdriverIO.Element,
  value: string,
): Promise<void> {
  const element: WebdriverIO.Element = await target;
  for (let attempt = 1; ; attempt++) {
    await tap(element);
    await element.setValue(value);
    if ((await element.getText()) === value) return;
    if (attempt === 3)
      throw new Error(`the field kept "${await element.getText()}", not the value typed`);
    await browser.pause(500);
  }
}

/** Wait until an element is gone. */
export async function gone(element: ChainablePromiseElement, timeout = 20_000): Promise<void> {
  await element.waitForExist({ reverse: true, timeout });
}

/** The keyboard away, so it covers nothing a spec taps next. */
export async function hideKeyboard(): Promise<void> {
  if (await browser.isKeyboardShown()) await browser.hideKeyboard();
}

/**
 * After a sign-in the app asks once to run without battery optimization (the check-ins, PL-070);
 * a person allows it.
 */
export async function allowBackground(): Promise<void> {
  const allow = button('Allow');
  if (await allow.waitForExist({ timeout: 8_000 }).catch(() => false)) await allow.click();
}

/** Quick add: type into the page's add field and press Return. */
export async function quickAdd(text: string): Promise<void> {
  const add = field('Add task');
  await tap(add);
  await add.addValue(text);
}

/** Press Return (the keyboard's Enter). */
export async function enter(): Promise<void> {
  await browser.pressKeyCode(66);
}

/** Log out from the account menu (and its question, when it asks), back to the sign-in page. */
export async function logOut(name: string): Promise<void> {
  await tap(account(name));
  await tap(menuItem('Log out'));
  const confirm = button('Log out');
  if (await confirm.waitForExist({ timeout: 3_000 }).catch(() => false)) await tap(confirm);
  await withText('Sign in to PeckList').waitForDisplayed({ timeout: 30_000 });
}

/** Go to a page from the bottom bar. */
export async function goTo(page: 'Today' | 'Mess Drawer' | 'Calendar' | 'Search' | 'More') {
  await hideKeyboard();
  await tap(button(page));
}

/** The notification shade, until a notification with this title is in it (or the time is up). */
export async function notification(
  title: string,
  timeout: number,
): Promise<ChainablePromiseElement> {
  const deadline = Date.now() + timeout;
  const shown = browser.$(`//*[@resource-id="android:id/title" and @text=${literal(title)}]`);
  for (;;) {
    await browser.openNotifications();
    await browser.pause(1_500);
    if (await shown.isExisting()) return shown;
    if (Date.now() > deadline) throw new Error(`no notification "${title}" within ${timeout} ms`);
    await browser.back();
    await browser.pause(10_000);
  }
}
