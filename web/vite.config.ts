import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import { configDefaults } from 'vitest/config';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';
import pkg from './package.json' with { type: 'json' };
import { serverPathPatterns } from './src/serverPaths.ts';
import { workspaceValidator } from './workspace-validator.ts';
import { precompress } from './precompress.ts';
import { BOOT_SCREEN_CSS, BOOT_SCREEN_HTML } from './src/app/layout/bootScreen.ts';

// The version the app shows under its menu: what a release or CI build stamps (the Dockerfile's
// VERSION), else package.json's. A plain dev stamp falls back too.
const stamped = process.env.PECKLIST_VERSION;
const version = stamped && !stamped.startsWith('0.0.0') ? stamped : pkg.version;
const revision = (process.env.PECKLIST_REVISION ?? '').slice(0, 7);
// Where a modified build's source is (the AGPL's offer, Settings > About): a fork sets its own.
const sourceUrl = process.env.PECKLIST_SOURCE_URL ?? '';
/** Stands in for the build's stamp until the bundle's names are known (pecklist-build-stamp). */
const BUILD_STAMP = '__PECKLIST_BUILD__';

export default defineConfig({
  define: {
    __APP_VERSION__: JSON.stringify(version),
    __APP_REVISION__: JSON.stringify(/^[0-9a-f]{7}$/.test(revision) ? revision : ''),
    __APP_SOURCE_URL__: JSON.stringify(/^https?:\/\/\S+$/.test(sourceUrl) ? sourceUrl : ''),
  },
  // Vite's default 5173 often falls inside a port range Windows reserves for Hyper-V/WSL.
  server: {
    port: 6173,
    strictPort: true,
    // Native file events on Windows miss edits (branch switches, scripted edits, the pre-commit
    // hook rewriting files), leaving the browser on stale modules. Polling is reliable there.
    ...(process.platform === 'win32' ? { watch: { usePolling: true, interval: 300 } } : {}),
    // `PECKLIST_SERVER=http://localhost:5000 pnpm dev` talks to a running server; without it the
    // app runs standalone, as a static PWA does.
    ...(process.env.PECKLIST_SERVER
      ? {
          proxy: {
            '/api': { target: process.env.PECKLIST_SERVER, changeOrigin: true },
            '/auth': { target: process.env.PECKLIST_SERVER, changeOrigin: true },
          },
        }
      : {}),
  },
  // An IPv4 address, not `localhost`: in a container `localhost` may be IPv6 for one side and
  // IPv4 for the other, and the e2e run then never finds the server.
  preview: { host: '127.0.0.1', port: 6174, strictPort: true },
  plugins: [
    react(),
    // The start-up screen in the page itself, so the first paint is PeckList and not a blank page
    // while the app's code loads (src/app/layout/bootScreen.ts). public/boot.js picks light or dark.
    // Both go first in the head, ahead of the app's script and its preloads: boot.js holds the page
    // until it has arrived, and behind fifty preloads on a server that takes six requests at a time
    // the start-up screen came 0.2 s late (4x CPU).
    // The last-seen first screen goes over it when the app kept one (public/boot-snapshot.js, Plan
    // C): first in the body, so the first paint has it, and fetched from the head with boot.js, not
    // behind the preloads. It is stamped with the build (the entry script's hashed name), as a kept
    // screen's class names only hold for the build that drew it.
    {
      name: 'pecklist-boot-screen',
      transformIndexHtml: (html) =>
        html
          .replace(
            '<div id="root"></div>',
            `<script src="/boot-snapshot.js" data-build="${BUILD_STAMP}"></script><div id="root">${BOOT_SCREEN_HTML}</div>`,
          )
          .replace(
            '<meta charset="UTF-8" />',
            `<meta charset="UTF-8" /><style>${BOOT_SCREEN_CSS}</style><script src="/boot.js"></script>` +
              '<link rel="preload" href="/boot-snapshot.js" as="script" />',
          ),
    },
    {
      name: 'pecklist-build-stamp',
      transformIndexHtml: {
        order: 'post',
        handler: (html) => {
          const entry = /<script type="module" crossorigin src="([^"]+)"/.exec(html)?.[1];
          return html.replace(
            `data-build="${BUILD_STAMP}"`,
            `data-build="${entry ?? `dev-${Date.now()}`}"`,
          );
        },
      },
    },
    workspaceValidator(fileURLToPath(new URL('../schema/workspace.schema.json', import.meta.url))),
    VitePWA({
      registerType: 'prompt',
      includeAssets: [
        'icon.svg',
        'icon-maskable.svg',
        'favicon.svg',
        'icons/icon-180.png',
        'icons/icon-192.png',
        'icons/icon-512.png',
        'icons/icon-maskable-512.png',
      ],
      workbox: {
        // Page loads of the server's own paths go to the network, never the app shell: signing in
        // with a provider and its return to the callback are page loads (src/serverPaths.ts).
        navigateFallbackDenylist: serverPathPatterns,
        // Reminders: a click on a notification opens its task (public/sw-notifications.js). The
        // hashed files come straight from the precache (public/sw-routes.js).
        importScripts: ['sw-notifications.js', 'sw-routes.js'],
      },
      manifest: {
        name: 'PeckList',
        short_name: 'PeckList',
        description: 'Tasks and calendar, offline-first',
        theme_color: '#5A8A4E',
        background_color: '#FAFAF7',
        display: 'standalone',
        // The SVG for browsers that take it; PNGs (public/icons, rendered from icon.svg) for
        // those that want a bitmap at a set size.
        icons: [
          { src: 'icon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any' },
          { src: 'icon-maskable.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'maskable' },
          { src: 'icons/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
          { src: 'icons/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
          {
            src: 'icons/icon-maskable-512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'maskable',
          },
        ],
      },
    }),
    precompress(),
  ],
  test: {
    environment: 'jsdom',
    setupFiles: ['./src/test/setup.ts'],
    // UI tests type and click through whole flows in jsdom; under coverage on a busy machine the
    // longer ones pass 5 s now and then, which failed pushes at random. CI's runner is shared and
    // slower again (a settings flow took 15 s there; with other jobs on the same runner, 30 s).
    // Here too the machine is often shared: with other suites running beside a push, 15 s failed
    // tests that take 2 to 6 s alone (four pushes on 2026-11-21), so 30 s. The longest walks name
    // 90_000 of their own, above both.
    testTimeout: process.env.CI ? 45_000 : 30_000,
    include: ['src/**/*.test.{ts,tsx}'],
    // The real-browser tests run in vitest.browser.config.ts only: in jsdom there is no layout.
    exclude: [...configDefaults.exclude, 'src/**/*.browser.test.{ts,tsx}'],
    coverage: {
      provider: 'v8',
      include: ['src/**/*.{ts,tsx}'],
      exclude: ['src/**/*.test.{ts,tsx}', 'src/test/**', 'src/main.tsx', 'src/**/*.d.ts'],
      reporter: ['text-summary', 'html', 'cobertura', 'json-summary'],
      // A safety net against untested new code, not a target. Behavior tests (fixtures,
      // contract suites, E2E flows) are what catch unintended changes. See CONTRIBUTING.md.
      thresholds: {
        'src/core/**': { lines: 80, branches: 70 },
        'src/adapters/**': { lines: 70, branches: 60 },
        'src/app/**': { lines: 60, branches: 50 },
      },
    },
  },
});
