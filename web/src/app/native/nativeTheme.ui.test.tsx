// What Android draws before the page (the launch screen, the window) follows the light or dark
// picked in Settings (shell api 20; Ben, 0.18.0-rc.4: a white flash starting the app in dark).
import { act, render } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { updateSettings } from '../../core/settings.ts';
import { FakeShell } from '../../test/fakeShell.ts';
import { testStore } from '../../test/renderApp.tsx';
import { StoreContext } from '../store/hooks.ts';
import { NativeTheme, THEME_API } from './nativeTheme.ts';
import { setNativeShell } from './shell.ts';

/** The shell at the api a test asks for, keeping each mode it is handed. */
class ThemeShell extends FakeShell {
  handed: string[] = [];
  constructor(api = 20) {
    super(api);
  }
  setTheme(mode: 'light' | 'dark' | 'system') {
    this.handed.push(mode);
    return Promise.resolve();
  }
}

afterEach(() => setNativeShell(null));

const settle = () => act(() => new Promise((done) => setTimeout(done, 20)));

async function mounted(shell: ThemeShell, init = true) {
  setNativeShell(shell);
  const store = testStore();
  if (init) await store.getState().init();
  render(
    <StoreContext.Provider value={store}>
      <NativeTheme />
    </StoreContext.Provider>,
  );
  await settle();
  return store;
}

describe('the launch screen is in the picked light or dark', () => {
  it('hands over the phone’s own at start, then each pick as it is made or synced in', async () => {
    const shell = new ThemeShell();
    const store = await mounted(shell);
    expect(shell.handed).toEqual(['system']);

    act(() => store.getState().apply((ctx, ws) => updateSettings(ctx, ws, { themeMode: 'dark' })));
    await settle();
    expect(shell.handed).toEqual(['system', 'dark']);

    act(() => store.getState().apply((ctx, ws) => updateSettings(ctx, ws, { themeMode: 'light' })));
    await settle();
    act(() =>
      store.getState().apply((ctx, ws) => updateSettings(ctx, ws, { themeMode: 'system' })),
    );
    await settle();
    expect(shell.handed).toEqual(['system', 'dark', 'light', 'system']);
  });

  it('waits for the tasks to load, so the phone’s own never undoes a pick not read yet', async () => {
    const shell = new ThemeShell();
    const store = await mounted(shell, false);
    expect(shell.handed).toEqual([]);
    await act(() => store.getState().init());
    await settle();
    expect(shell.handed).toEqual(['system']);
  });

  it('asks nothing of a shell before api 20', async () => {
    const shell = new ThemeShell(19);
    const store = await mounted(shell);
    act(() => store.getState().apply((ctx, ws) => updateSettings(ctx, ws, { themeMode: 'dark' })));
    await settle();
    expect(shell.handed).toEqual([]);
  });
});

describe('the shell this repository ships answers the theme calls', () => {
  // The page asks for api 20 before it calls setTheme: a shell that reports less, or has no method
  // of that name, would leave every launch screen following the phone's own setting, silently.
  const shell = readFileSync(
    resolve(process.cwd(), '../mobile/android/app/src/main/java/com/pecklist/app/ShellPlugin.java'),
    'utf8',
  );

  it('reports at least the api the page waits for', () => {
    const reported = Number(/private static final int API = (\d+);/.exec(shell)?.[1]);
    expect(reported).toBeGreaterThanOrEqual(THEME_API);
  });

  it('has the setTheme method the page calls, taking the mode', () => {
    expect(shell).toMatch(/@PluginMethod\s+public void setTheme\(PluginCall call\)/);
    expect(shell).toMatch(/call\.getString\("mode"\)/);
  });
});
