import js from '@eslint/js';
import globals from 'globals';
import reactHooks from 'eslint-plugin-react-hooks';
import reactRefresh from 'eslint-plugin-react-refresh';
import tseslint from 'typescript-eslint';
import { noLiteralUiText } from './scripts/eslint-no-literal-ui-text.mjs';

export default tseslint.config(
  {
    ignores: [
      '**/dist',
      '**/dev-dist',
      '**/coverage',
      '**/node_modules',
      'CHANGELOG.md',
      'mobile/android',
      'website/build',
      'website/.docusaurus',
      'website/versioned_docs',
      // Built from web/src by scripts/build-quick-add.mjs.
      'server/src/PeckList.Server/Api/quickadd.js',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.strict,
  {
    // noUncheckedIndexedAccess makes every index access optional; a `!` after an explicit
    // bounds check is the clearest way to say "this exists".
    rules: { '@typescript-eslint/no-non-null-assertion': 'off' },
  },
  {
    files: ['web/src/**/*.{ts,tsx}'],
    languageOptions: { globals: globals.browser },
    plugins: { 'react-hooks': reactHooks, 'react-refresh': reactRefresh },
    rules: {
      ...reactHooks.configs.recommended.rules,
      'react-refresh/only-export-components': ['warn', { allowConstantExport: true }],
    },
  },
  {
    // Text people see goes through t() so it can be translated (PL-148). Tests, contract suites,
    // the demo workspace's sample tasks and the developer pages are not translated.
    files: ['web/src/app/**/*.tsx'],
    ignores: ['web/src/**/*.test.tsx', 'web/src/**/*.contract.tsx'],
    plugins: { pecklist: { rules: { 'no-literal-ui-text': noLiteralUiText } } },
    rules: { 'pecklist/no-literal-ui-text': 'error' },
  },
  {
    // Ports and adapters: the domain core stays free of UI libraries and adapters.
    files: ['web/src/core/**/*.ts'],
    ignores: ['web/src/**/*.test.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['react', 'react-*', '@mui/*', '@emotion/*'],
              message: 'core must not depend on UI libraries',
            },
            {
              group: ['**/adapters/**', '**/app/**'],
              message: 'core must not import adapters or UI',
            },
            {
              group: ['idb', 'ulid', 'ajv', 'zustand'],
              message: 'core reaches libraries through ports',
            },
          ],
        },
      ],
    },
  },
  {
    files: ['**/*.{mjs,ts}'],
    ignores: ['web/src/**'],
    languageOptions: { globals: globals.node },
  },
  // The docs site's config and build plugins run in Node.
  {
    files: ['website/*.js', 'website/src/remark/**/*.js'],
    languageOptions: { globals: globals.node },
  },
  // Scripts the service worker imports as they are (not bundled): service-worker globals.
  {
    files: ['web/public/**/*.js'],
    ignores: ['web/public/boot.js', 'web/public/boot-snapshot.js'],
    languageOptions: { globals: globals.serviceworker },
  },
  // The page's own first scripts, before the app: the start-up screen's light or dark, and the
  // last-seen first screen.
  {
    files: ['web/public/boot.js', 'web/public/boot-snapshot.js'],
    languageOptions: { globals: globals.browser },
  },
);
