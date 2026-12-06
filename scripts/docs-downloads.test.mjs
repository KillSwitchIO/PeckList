// pnpm test:scripts: each docs version's downloads and install commands follow its own release.
import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import downloads, {
  describe,
  releaseFor,
  resetReleaseList,
  whatIs,
} from '../website/src/remark/downloads.js';
import { describeRelease } from './ci/release-page.mjs';

const repo = 'https://gitlab.com/killswitch10/pecklist';
const direct = (tag, file) => `${repo}/-/releases/${tag}/downloads/${file}`;
const release = (tag, created, files, version = /^v(.+?)\+/.exec(tag)[1]) => ({
  tag_name: tag,
  created_at: created,
  assets: {
    links: [
      {
        name: 'image-digest',
        url: `https://registry.gitlab.com/killswitch10/pecklist:${version}@sha256:${'a'.repeat(64)}`,
        link_type: 'image',
      },
      ...files.map(([name, asset]) => ({
        name,
        url: `https://api/packages/${name}`,
        direct_asset_url: direct(tag, asset),
      })),
    ],
  },
});
const releases = [
  release('v0.17.0+20261202', '2026-12-02T10:00:00Z', [
    ['pecklist-android-0.17.0.apk', 'pecklist-android.apk'],
    ['pecklist-play-0.17.0.aab', 'pecklist-play.aab'],
    ['pecklist_0.17.0_amd64.deb', 'pecklist_amd64.deb'],
    ['SHA256SUMS (checksums)', 'SHA256SUMS'],
  ]),
  release('v0.18.0-rc.3+20261206', '2026-12-06T10:00:00Z', [
    ['pecklist-android-0.18.0-rc.3.apk', 'pecklist-android.apk'],
  ]),
  // Set back to the last release's date on purpose, like a real pre-release.
  { ...release('v0.18.0-rc.1+20261206', '2026-12-05T10:00:00Z', []), released_at: '2026-12-02' },
  release('v0.9.0+20261108', '2026-11-08T10:00:00Z', [
    ['pecklist-android-0.9.0.apk', 'pecklist-android.apk'],
  ]),
];

afterEach(() => {
  resetReleaseList();
  delete globalThis.fetchWas;
});

test('a docs version finds its own release, and Next the newest, a release candidate included', () => {
  assert.equal(releaseFor(releases, '0.17.0').tag_name, 'v0.17.0+20261202');
  assert.equal(releaseFor(releases, '0.9.0').tag_name, 'v0.9.0+20261108');
  assert.equal(releaseFor(releases, '0.18.0'), undefined);
  assert.equal(releaseFor(releases, undefined).tag_name, 'v0.18.0-rc.3+20261206');
});

test('Next follows the version, not the date: the release over its candidates, a newer line over both', () => {
  const rc = (tag, created) => release(tag, created, []);
  const final = rc('v0.18.0+20261207', '2026-12-07T10:00:00Z');
  // The final release is newer than its candidates by version, and Next switches to it.
  assert.equal(releaseFor([...releases, final], undefined).tag_name, 'v0.18.0+20261207');
  // Even when its page was made earlier than a candidate's (candidates are cut again in a batch).
  const early = rc('v0.18.0+20261201', '2026-12-01T10:00:00Z');
  assert.equal(releaseFor([...releases, early], undefined).tag_name, 'v0.18.0+20261201');
  // The next line's first candidate is newer than the release before it.
  const next = rc('v0.18.1-rc.1+20261208', '2026-12-08T10:00:00Z');
  assert.equal(releaseFor([...releases, early, next], undefined).tag_name, 'v0.18.1-rc.1+20261208');
  // Versions compare as numbers: 0.17.0 is newer than 0.9.0, rc.10 than rc.9.
  assert.equal(releaseFor([releases[3], releases[0]], undefined).tag_name, 'v0.17.0+20261202');
  const nine = rc('v0.19.0-rc.9+20261210', '2026-12-10T10:00:00Z');
  const ten = rc('v0.19.0-rc.10+20261211', '2026-12-09T10:00:00Z');
  assert.equal(releaseFor([nine, ten], undefined).tag_name, 'v0.19.0-rc.10+20261211');
  // A docs version never takes another version's release, a candidate's included.
  assert.equal(releaseFor([...releases, next], '0.18.1'), undefined);
});

test('the Downloads page describes every file the release page puts in its table', () => {
  // The table names these files for their stable paths; a file the docs can't describe would be a
  // row without a name on the page, or a rename the docs missed.
  const page = describeRelease({
    notes: '',
    image: 'registry.gitlab.com/killswitch10/pecklist',
    version: '0.18.0',
    prerelease: false,
    projectUrl: repo,
    tag: 'v0.18.0+20261207',
    signed: true,
  });
  const table = page.slice(0, page.indexOf('Everything else'));
  const files = [...table.matchAll(/\/downloads\/([^)]+)\)/g)].map((match) => match[1]);
  assert.ok(files.length >= 6, files.join(', '));
  for (const file of files) assert.notEqual(whatIs(file), '', file + ' has no description');
});

test('a release lists the files it had, by their unversioned names, without the Play bundle', () => {
  const info = describe(releases[0]);
  assert.deepEqual(
    info.files.map((file) => file.asset),
    ['pecklist-android.apk', 'pecklist_amd64.deb', 'SHA256SUMS'],
  );
  assert.equal(info.version, '0.17.0');
  assert.equal(info.image, `registry.gitlab.com/killswitch10/pecklist:0.17.0`);
  assert.equal(info.files[0].url, direct('v0.17.0+20261202', 'pecklist-android.apk'));
  assert.equal(describe(releases[1]).prerelease, true);
});

test('files are described, including the names older releases used', () => {
  assert.match(whatIs('pecklist-setup-x64.exe'), /Windows installer/);
  assert.equal(
    whatIs('pecklist-cli-linux-arm64.AppImage'),
    'Command line, AppImage for Linux arm64',
  );
  assert.equal(whatIs('pecklist-linux-x64.tar.gz'), 'Server, portable, Linux x64');
  assert.equal(whatIs('pecklist-cli-win-x64.zip'), 'Command line, portable, Windows x64');
  assert.match(whatIs('pecklist.aarch64.rpm'), /Server, Fedora.*arm64/);
  assert.equal(whatIs('something-new.bin'), '');
});

const tree = () => ({
  type: 'root',
  children: [
    { type: 'code', lang: 'downloads', value: '' },
    {
      type: 'code',
      lang: 'bash',
      value: `BASE=${repo}/-/releases/permalink/latest/downloads\ncurl -LO "$BASE/pecklist_$ARCH.deb"`,
    },
    {
      type: 'paragraph',
      children: [{ type: 'link', url: `${repo}/-/releases`, children: [] }],
    },
  ],
});
const mockList = (response) => {
  globalThis.fetch = async () => response;
};
const run = async (path, versions = ['0.17.0', '0.9.0']) => {
  const root = tree();
  await downloads({ root: process.cwd(), repo, versions })(root, { path });
  return root;
};
const flat = (node) => JSON.stringify(node);

test('a docs version rewrites its install commands and Downloads page to its own release', async () => {
  mockList({ ok: true, json: async () => releases });
  const root = await run(String.raw`C:\x\website\versioned_docs\version-0.9.0\install\linux.md`);
  const text = flat(root);
  assert.match(text, /releases\/v0\.9\.0\+20261108\/downloads\\ncurl/);
  assert.doesNotMatch(text, /permalink/);
  assert.match(
    text,
    /"url":"https:\/\/gitlab\.com\/killswitch10\/pecklist\/-\/releases\/v0\.9\.0\+20261108"/,
  );
  assert.match(text, /These are the files of PeckList 0\.9\.0/);
  assert.doesNotMatch(text, /0\.17\.0/);
});

test('Next uses the newest release and says it is a release candidate', async () => {
  mockList({ ok: true, json: async () => releases });
  const text = flat(await run('/repo/docs/install/linux.md'));
  assert.match(text, /releases\/v0\.18\.0-rc\.3\+20261206\/downloads/);
  assert.match(
    text,
    /Next documents the code on main\. These files are the newest release, 0\.18\.0-rc\.3/,
  );
  assert.match(text, /release candidate/);
});

test('when the release list cannot be read, the build goes on and the commands keep their latest address', async () => {
  mockList({ ok: false, status: 503 });
  const warnings = [];
  const warn = console.warn;
  console.warn = (...args) => warnings.push(args.join(' '));
  try {
    const text = flat(await run('/repo/docs/install/linux.md'));
    assert.match(text, /permalink\/latest\/downloads/);
    assert.match(text, /release list/);
    assert.match(warnings.join('\n'), /\[downloads\].*503.*linking the release list instead/);
  } finally {
    console.warn = warn;
  }
});

test('a page with nothing to rewrite never asks GitLab', async () => {
  globalThis.fetch = async () => {
    throw new Error('should not be called');
  };
  const root = { type: 'root', children: [{ type: 'paragraph', children: [] }] };
  await downloads({ root: process.cwd(), repo, versions: [] })(root, { path: '/repo/docs/x.md' });
});
