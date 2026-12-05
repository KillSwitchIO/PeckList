// Loaded into the app's service worker (vite.config.ts, workbox importScripts). The build's hashed
// files (/assets/*) come straight from the precache, where the browser reads them without running
// the worker's script for each one (static routing, InstallEvent.addRoutes). On Android, a cold
// start's first screen shows about 0.1 s sooner. A file the precache doesn't hold goes to the
// network, as it does now, and a browser without static routing is unchanged.
self.addEventListener('install', (event) => {
  if (typeof event.addRoutes !== 'function' || typeof URLPattern !== 'function') return;
  event.addRoutes({
    // This origin's /assets/ only: a file of the same name elsewhere is not the build's.
    condition: {
      urlPattern: new URLPattern({ pathname: '/assets/*', baseURL: self.location.href }),
    },
    // Workbox's precache, which keeps hashed files under their own address (workbox-core's
    // cacheNames.precache; a unit test holds the two equal).
    source: { cacheName: 'workbox-precache-v2-' + self.registration.scope },
  });
});
