import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { runInNewContext } from 'node:vm';
import { describe, expect, it, vi } from 'vitest';

const SCOPE = 'https://tasks.example.com/';

interface Route {
  condition: { urlPattern: URLPattern };
  source: { cacheName: string };
}

// The service worker's routes script (public/sw-routes.js), run as the worker would, and its
// install event. `addRoutes: false`: a browser without static routing.
function install({ addRoutes = true } = {}) {
  const listeners = new Map<string, (event: unknown) => void>();
  const self = {
    location: { href: `${SCOPE}sw.js` },
    registration: { scope: SCOPE },
    addEventListener: (type: string, listener: (event: unknown) => void) =>
      listeners.set(type, listener),
  };
  runInNewContext(readFileSync('public/sw-routes.js', 'utf8'), { self, URLPattern });
  const routes = vi.fn<(route: Route) => void>();
  listeners.get('install')!(addRoutes ? { addRoutes: routes } : {});
  return routes;
}

describe('the service worker routes', () => {
  it("takes this origin's hashed files straight from the precache", () => {
    const routes = install();

    expect(routes).toHaveBeenCalledTimes(1);
    const { condition } = routes.mock.calls[0]![0];
    expect(condition.urlPattern.test(`${SCOPE}assets/index-DPGn0BYu.js`)).toBe(true);
    expect(condition.urlPattern.test(`${SCOPE}assets/index-B1a2C3d4.css`)).toBe(true);
    for (const other of [
      `${SCOPE}today`,
      `${SCOPE}boot-snapshot.js`,
      `${SCOPE}api/assets/x.js`,
      'https://cdn.example.net/assets/x.js',
    ]) {
      expect(condition.urlPattern.test(other), other).toBe(false);
    }
  });

  it("reads Workbox's own precache", async () => {
    const routes = install();
    // workbox-core, as the generated worker has it (a dependency of workbox-window). It reads the
    // worker's scope when it loads.
    vi.stubGlobal('registration', { scope: SCOPE });
    const fromWindow = createRequire(createRequire(import.meta.url).resolve('workbox-window'));
    const names = (await import(
      pathToFileURL(fromWindow.resolve('workbox-core/_private/cacheNames.js')).href
    )) as { cacheNames: { getPrecacheName: () => string } };

    expect(routes.mock.calls[0]![0].source.cacheName).toBe(names.cacheNames.getPrecacheName());
    vi.unstubAllGlobals();
  });

  it('leaves a browser without static routing as it was', () => {
    expect(() => install({ addRoutes: false })).not.toThrow();
  });
});
