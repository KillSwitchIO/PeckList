// pnpm test:scripts: the checks a release passes on its way from commit to published.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cutProblems, releasedAtFor } from './ci/cut-release.mjs';
import { labelProblem, promotedTags } from './ci/promote-image.mjs';
import {
  describeRelease,
  digestOfRelease,
  downloadLinks,
  downloadTable,
  isDownload,
  isPlayBundle,
  linkedFiles,
  versionedName,
  versionedSums,
  imageDigestLink,
  uploadTargets,
} from './ci/release-page.mjs';
import { releaseProblems } from './release-guard.mjs';
import { plannedVersion } from './versions.mjs';

const digest = `sha256:${'a'.repeat(64)}`;
const image = 'registry.gitlab.com/killswitch10/pecklist';

const release = (overrides = {}) => ({
  changes: [
    { path: 'CHANGELOG.md', added: 40, removed: 0 },
    { path: 'web/package.json', added: 1, removed: 1 },
    { path: 'web/src/core/workspace.ts', added: 1, removed: 1 },
    { path: 'server/Directory.Build.props', added: 1, removed: 1 },
    { path: 'mobile/android/app/version.properties', added: 2, removed: 2 },
    { path: 'website/versions.json', added: 1, removed: 0 },
    { path: 'website/versioned_docs/version-0.8.0/index.md', added: 90, removed: 0 },
    { path: 'website/versioned_sidebars/version-0.8.0-sidebars.json', added: 30, removed: 0 },
  ],
  title: 'chore(release): 0.8.0',
  versions: ['0.8.0', '0.8.0', '0.8.0', '0.8.0'],
  ...overrides,
});

test('a release merge request holds the version, the changelog and the docs copy, nothing else', () => {
  assert.deepEqual(releaseProblems(release()), []);
});

test('code on a release branch fails the guard, so the branch name cannot dodge the tests', () => {
  const [problem] = releaseProblems(
    release({ changes: [{ path: 'server/src/Secret.cs', added: 3, removed: 0 }] }),
  );
  assert.match(problem, /server\/src\/Secret\.cs is not part of a release/);
});

test('a change hidden inside a version file fails the guard', () => {
  const [problem] = releaseProblems(
    release({ changes: [{ path: 'web/src/core/workspace.ts', added: 2, removed: 1 }] }),
  );
  assert.match(problem, /changes more than its version/);
});

test("a final release's APK also goes under the plain version, for F-Droid", () => {
  const files = [
    'pecklist-linux-x64.tar.gz',
    'pecklist-android.apk',
    'pecklist-play.aab',
    'SHA256SUMS',
  ];
  // The Play bundle is for the Play Console, not F-Droid: under its commit only.
  assert.deepEqual(uploadTargets(files, '0.12.0', 'abc1234'), [
    { file: 'pecklist-linux-x64.tar.gz', packageVersion: '0.12.0-abc1234' },
    { file: 'pecklist-android.apk', packageVersion: '0.12.0-abc1234' },
    { file: 'pecklist-play.aab', packageVersion: '0.12.0-abc1234' },
    { file: 'SHA256SUMS', packageVersion: '0.12.0-abc1234' },
    { file: 'pecklist-android.apk', packageVersion: '0.12.0' },
  ]);
  // F-Droid ships finals only, so a release candidate's APK stays under its commit alone.
  assert.equal(
    uploadTargets(files, '0.12.0-rc.1', 'abc1234').filter(
      (each) => !each.packageVersion.includes('abc'),
    ).length,
    0,
  );
});

test('the Android version file may change its version and code, nothing more', () => {
  const [problem] = releaseProblems(
    release({ changes: [{ path: 'mobile/android/app/version.properties', added: 3, removed: 2 }] }),
  );
  assert.match(problem, /version\.properties changes more than its version/);
});

test('a version code that does not follow from the version fails the guard', () => {
  assert.deepEqual(releaseProblems(release({ androidCode: 800_999 })), []);
  const [problem] = releaseProblems(release({ androidCode: 800_001 }));
  assert.match(problem, /versionCode=800001; 0\.8\.0 is 800999/);
});

test('a title that would not stamp the build fails the guard', () => {
  const [problem] = releaseProblems(release({ title: 'Release 0.8.0' }));
  assert.match(problem, /must be "chore\(release\): 0\.8\.0"/);
});

test('version files that disagree fail the guard', () => {
  const problems = releaseProblems(release({ versions: ['0.8.0', '0.7.0', '0.8.0'] }));
  assert.match(problems[0], /differ/);
});

const cut = (overrides = {}) => ({
  versions: ['0.8.0', '0.8.0', '0.8.0', '0.8.0'],
  message:
    "Merge branch 'release/0.8.0' into 'main'\n\nchore(release): 0.8.0\n\nSee merge request x!1",
  imageVersion: '0.8.0',
  digest,
  existingTags: [],
  notes: '### Added',
  deployedToTest: true,
  ...overrides,
});

test('a release commit that was built, stamped and deployed can be cut', () => {
  assert.deepEqual(cutProblems(cut()), []);
});

test('only the release commit can be cut', () => {
  const [problem] = cutProblems(
    cut({ message: 'fix: something\n\nmentions chore(release): 0.8.0' }),
  );
  assert.match(problem, /not the release commit/);
});

test('an image stamped otherwise cannot be cut', () => {
  const [problem] = cutProblems(cut({ imageVersion: '0.8.1-edge.abc' }));
  assert.match(problem, /says 0\.8\.1-edge\.abc, not 0\.8\.0/);
});

test('a commit with no recorded digest cannot be cut', () => {
  assert.match(cutProblems(cut({ digest: undefined }))[0], /no image digest/);
});

test('a version already released cannot be cut again', () => {
  const [problem] = cutProblems(cut({ existingTags: ['v0.8.0+20261101'] }));
  assert.match(problem, /already released: v0\.8\.0\+20261101/);
});

test('a commit the test server never took cannot be cut, and says what to do', () => {
  assert.match(cutProblems(cut({ deployedToTest: false }))[0], /retry deploy-test/);
});

const v070 = { tag_name: 'v0.7.0+20261104', released_at: '2026-11-04T01:41:47.568Z' };
const v060 = { tag_name: 'v0.6.0+20261103', released_at: '2026-11-03T18:36:21.468Z' };

test('a pre-release is dated before the newest full release, so it never becomes the latest', () => {
  assert.equal(releasedAtFor(true, [v070, v060]), '2026-11-04T00:41:47.568Z');
});

test('each pre-release shows above the one before it, and still below the full release', () => {
  const rc1 = { tag_name: 'v0.8.0-rc.1+20261106', released_at: '2026-11-04T00:41:47.568Z' };
  const rc2 = { tag_name: 'v0.8.0-rc.2+20261106', released_at: '2026-11-04T00:41:48.568Z' };
  const rc3 = releasedAtFor(true, [v070, rc2, rc1, v060]);
  assert.equal(rc3, '2026-11-04T00:41:49.568Z');
  assert.ok(Date.parse(rc3) > Date.parse(rc2.released_at));
  assert.ok(Date.parse(rc3) < Date.parse(v070.released_at));
});

test('a pre-release dated after the full release does not pull the next one up with it', () => {
  // What happened: rc.1 had its real date, so it was the latest, and rc.2 went below it.
  const stray = { tag_name: 'v0.8.0-rc.1+20261106', released_at: '2026-11-06T01:41:32.454Z' };
  assert.equal(releasedAtFor(true, [stray, v070, v060]), '2026-11-04T00:41:47.568Z');
});

test('pre-releases for an older release leave the next one where it starts', () => {
  const older = { tag_name: 'v0.7.0-rc.1+20261103', released_at: '2026-11-03T17:36:21.468Z' };
  assert.equal(releasedAtFor(true, [v070, v060, older]), '2026-11-04T00:41:47.568Z');
});

test('a pre-release never reaches the full release, however many there are', () => {
  const last = { tag_name: 'v0.8.0-rc.9+20261106', released_at: '2026-11-04T01:41:46.568Z' };
  assert.equal(releasedAtFor(true, [v070, last]), '2026-11-04T01:41:46.568Z');
});

test('a release is dated now, and so is a pre-release with no full release before it', () => {
  assert.equal(releasedAtFor(false, [v070]), undefined);
  assert.equal(releasedAtFor(true, []), undefined);
  assert.equal(
    releasedAtFor(true, [{ tag_name: 'v0.1.0-rc.1+1', released_at: v070.released_at }]),
    undefined,
  );
});

test('a release names its digest in the link the compose repository and promote-image read', () => {
  const link = imageDigestLink(image, '0.8.0', digest);
  assert.equal(link.name, 'image-digest');
  assert.ok(link.url.endsWith(`@${digest}`));
  assert.equal(digestOfRelease({ assets: { links: [link] } }), digest);
});

test('a release with no digest link, or a malformed one, names nothing', () => {
  assert.equal(digestOfRelease({ assets: { links: [] } }), null);
  const bad = { name: 'image-digest', url: 'https://x:0.8.0@sha256:short' };
  assert.equal(digestOfRelease({ assets: { links: [bad] } }), null);
  assert.equal(digestOfRelease(null), null);
});

test('a download shows its version, and keeps the stable path that latest-download links use', () => {
  const [apk, sums] = downloadLinks('https://api', '0.8.0-abc', '0.8.0', [
    'pecklist-android.apk',
    'SHA256SUMS',
  ]);
  assert.equal(apk.name, 'pecklist-android-0.8.0.apk');
  assert.equal(apk.direct_asset_path, '/pecklist-android.apk');
  assert.equal(
    apk.url,
    'https://api/packages/generic/pecklist/0.8.0-abc/pecklist-android-0.8.0.apk',
  );
  assert.equal(sums.name, 'SHA256SUMS (checksums)');
  assert.equal(sums.direct_asset_path, '/SHA256SUMS');
  assert.ok(sums.url.endsWith('/SHA256SUMS'));
});

test('every kind of download takes its version before the extension', () => {
  const names = {
    'pecklist-android.apk': 'pecklist-android-0.8.0-rc.2.apk',
    'pecklist-play.aab': 'pecklist-play-0.8.0-rc.2.aab',
    'pecklist-server-linux-x64-portable.tar.gz':
      'pecklist-server-linux-x64-portable-0.8.0-rc.2.tar.gz',
    'pecklist-server-linux-arm64-portable.tar.gz':
      'pecklist-server-linux-arm64-portable-0.8.0-rc.2.tar.gz',
    'pecklist-server-win-x64-portable.zip': 'pecklist-server-win-x64-portable-0.8.0-rc.2.zip',
    'pecklist-cli-linux-x64-portable.tar.gz': 'pecklist-cli-linux-x64-portable-0.8.0-rc.2.tar.gz',
    'pecklist-cli-win-arm64-portable.zip': 'pecklist-cli-win-arm64-portable-0.8.0-rc.2.zip',
    'pecklist_amd64.deb': 'pecklist_0.8.0-rc.2_amd64.deb',
    'pecklist-cli_arm64.deb': 'pecklist-cli_0.8.0-rc.2_arm64.deb',
    'pecklist.x86_64.rpm': 'pecklist-0.8.0-rc.2.x86_64.rpm',
    'pecklist-cli.aarch64.rpm': 'pecklist-cli-0.8.0-rc.2.aarch64.rpm',
    'pecklist-server-linux-x64.AppImage': 'pecklist-server-linux-x64-0.8.0-rc.2.AppImage',
    'pecklist-cli-linux-arm64.AppImage': 'pecklist-cli-linux-arm64-0.8.0-rc.2.AppImage',
    'pecklist-setup-x64.exe': 'pecklist-setup-0.8.0-rc.2-x64.exe',
    SHA256SUMS: 'SHA256SUMS',
  };
  for (const [file, saved] of Object.entries(names)) {
    assert.equal(versionedName(file, '0.8.0-rc.2'), saved);
  }
});

test('the downloads folder puts its packages, archives, AppImages, APK, Play bundle, installer and checksums on the page', () => {
  const folder = [
    'pecklist_amd64.deb',
    'pecklist-cli.aarch64.rpm',
    'pecklist-server-linux-x64-portable.tar.gz',
    'pecklist-cli-win-arm64-portable.zip',
    'pecklist-server-linux-arm64.AppImage',
    'pecklist-android.apk',
    'pecklist-play.aab',
    'pecklist-setup-x64.exe',
    'SHA256SUMS',
    'test',
    'pecklist_i386.deb',
    'pecklist-setup-arm64.exe',
    'notes.txt',
    'runtime-x86_64',
  ];
  assert.deepEqual(folder.filter(isDownload), folder.slice(0, 9));
});

test('the checksums cover a file by either name', () => {
  const sums = versionedSums(
    'aaa  pecklist-server-win-x64-portable.zip\nbbb  pecklist-android.apk\n',
    '0.8.0',
  );
  assert.deepEqual(sums.trim().split('\n'), [
    'aaa  pecklist-server-win-x64-portable.zip',
    'bbb  pecklist-android.apk',
    'aaa  pecklist-server-win-x64-portable-0.8.0.zip',
    'bbb  pecklist-android-0.8.0.apk',
  ]);
});

test('a release gets its version, its minor line and latest; a pre-release only its own name', () => {
  assert.deepEqual(promotedTags('0.8.0', false), ['0.8.0', '0.8', 'latest']);
  assert.deepEqual(promotedTags('0.8.0-rc.1', true), ['0.8.0-rc.1', 'rc']);
  assert.deepEqual(promotedTags('0.9.0-beta.2', true), ['0.9.0-beta.2', 'beta']);
  // A pre-release of no named type has only its exact tag: it names no type to hold.
  assert.deepEqual(promotedTags('0.8.0-1', true), ['0.8.0-1']);
});

test('an image from another version or commit is not promoted', () => {
  const labels = {
    'org.opencontainers.image.version': '0.8.0',
    'org.opencontainers.image.revision': 'abc',
  };
  assert.equal(labelProblem(labels, '0.8.0', 'abc'), null);
  assert.match(labelProblem(labels, '0.9.0', 'abc'), /says version 0\.8\.0, not 0\.9\.0/);
  assert.match(labelProblem(labels, '0.8.0', 'def'), /built from abc, not def/);
  assert.match(labelProblem(undefined, '0.8.0', 'abc'), /says version nothing/);
});

test('a version prepared but never cut is prepared again, not skipped over', () => {
  assert.equal(plannedVersion('0.8.0', ['feat: x'], false), '0.8.0');
  assert.equal(plannedVersion('0.8.0', ['feat: x'], true), '0.9.0');
  assert.equal(plannedVersion('0.8.0', ['fix: x'], true), '0.8.1');
  // A pre-release moves on to its release either way.
  assert.equal(plannedVersion('0.8.0-rc.1', ['fix: x'], false), '0.8.0');
  assert.equal(plannedVersion('0.8.0-rc.1', ['fix: x'], true), '0.8.0');
  // A patch's pre-release with a feature since moves on to the minor.
  assert.equal(plannedVersion('0.12.1-rc.1', ['feat: x'], true), '0.13.0');
});

// --- The download table at the top of a release page ---

test('the release page opens with a short table of the downloads most people want', () => {
  const page = describeRelease({
    notes: '## 0.18.0',
    image,
    version: '0.18.0',
    prerelease: false,
    projectUrl: 'https://gitlab.com/o/p',
    tag: 'v0.18.0+20261207',
    signed: true,
  });
  // The table comes first, before the changelog.
  assert.ok(page.startsWith('| Get | Download |'));
  assert.ok(page.indexOf('| Get | Download |') < page.indexOf('## 0.18.0'));
  // Each row links to this release's own file, by the stable path the latest links use.
  assert.match(
    page,
    /\[`pecklist-setup-0\.18\.0-x64\.exe`\]\(https:\/\/gitlab\.com\/o\/p\/-\/releases\/v0\.18\.0\+20261207\/downloads\/pecklist-setup-x64\.exe\)/,
  );
  assert.match(page, /pecklist-android-0\.18\.0\.apk`\]\(.*\/downloads\/pecklist-android\.apk\)/);
  assert.match(page, /pecklist-server-linux-x64-0\.18\.0\.AppImage/);
  assert.match(page, /pecklist-server-linux-arm64-0\.18\.0\.AppImage/);
  assert.match(page, /`docker pull registry\.gitlab\.com\/killswitch10\/pecklist:0\.18\.0`/);
  assert.match(page, /\/downloads\/SHA256SUMS\)/);
  assert.match(page, /\/downloads\/SHA256SUMS\.sigstore\.json\)/);
  assert.match(page, /Everything else is under \*\*Assets\*\* below\./);
  assert.match(page, /\(https:\/\/docs\.pecklist\.com\/install\/downloads\/\)/);
  // A pre-release points at Next: the numbered docs are the last release's.
  assert.match(
    downloadTable({ image, version: '0.18.0-rc.1', projectUrl: 'https://p', prerelease: true }),
    /\(https:\/\/docs\.pecklist\.com\/next\/install\/downloads\/\)/,
  );
  // The page names no Play bundle: nothing links to it.
  assert.doesNotMatch(page, /\.aab|pecklist-play/);
});

test('without a tag the table still names the files, as plain text', () => {
  const table = downloadTable({ image, version: '0.18.0', projectUrl: 'https://p' });
  assert.match(table, /`pecklist-android-0\.18\.0\.apk`/);
  assert.doesNotMatch(table, /\]\(https:\/\/p\//);
});

// What a release job has: the files its checksums name (the Play bundle among them), then the
// release page and Assets list it makes from them (cut-release.mjs).
const folder = [
  'pecklist-setup-x64.exe',
  'pecklist-android.apk',
  'pecklist-play.aab',
  'pecklist-server-linux-x64.AppImage',
  'pecklist-server-linux-arm64.AppImage',
  'pecklist-cli-linux-x64.AppImage',
  'pecklist_amd64.deb',
  'pecklist.x86_64.rpm',
  'pecklist-server-linux-x64-portable.tar.gz',
  'SHA256SUMS',
];
const releasePage = (signed) => {
  const links = downloadLinks('https://api', '0.18.0-abc', '0.18.0', linkedFiles(folder, signed));
  const page = describeRelease({
    notes: '## 0.18.0',
    image,
    version: '0.18.0',
    prerelease: false,
    projectUrl: 'https://gitlab.com/o/p',
    tag: 'v0.18.0+20261207',
    signed,
  });
  // Every link of the page's table: the name it shows, and the file it points at.
  const table = page.slice(0, page.indexOf('## 0.18.0'));
  const rows = [...table.matchAll(/\[`([^`]+)`\]\([^)]*\/downloads\/([^)]+)\)/g)].map(
    ([, shown, file]) => ({ shown, file }),
  );
  return { page, links, rows };
};

test('the Play bundle is uploaded but not linked on the release page', () => {
  assert.deepEqual(folder.filter(isDownload), folder);
  assert.deepEqual(folder.filter(isPlayBundle), ['pecklist-play.aab']);
  for (const signed of [true, false]) {
    const { page, links } = releasePage(signed);
    // The Assets list: every download but the bundle.
    assert.equal(
      links.some((link) => /\.aab$|play/.test(link.direct_asset_path + link.url + link.name)),
      false,
    );
    assert.ok(links.some((link) => link.direct_asset_path === '/pecklist-android.apk'));
    assert.doesNotMatch(page, /\.aab|pecklist-play/);
  }
});

test('every link in the release page table is a file the release has, by the name its Assets list saves', () => {
  for (const signed of [true, false]) {
    const { links, rows } = releasePage(signed);
    // The table is there, with its files: the installer, the app, two AppImages and the checksums.
    assert.ok(rows.length >= 5, `only ${rows.length} linked files`);
    assert.ok(rows.some((row) => row.file === 'pecklist-android.apk'));
    for (const { shown, file } of rows) {
      const asset = links.find((link) => link.direct_asset_path === `/${file}`);
      assert.ok(asset, `${file} is linked on the page but is not one of the release's files`);
      // The name on the page is the one the file is saved under in the registry.
      assert.ok(
        asset.url.endsWith(`/${encodeURIComponent(shown)}`),
        `${shown} is not ${asset.url}`,
      );
      assert.equal(shown, versionedName(file, '0.18.0'));
    }
  }
});

test('a release without a signature does not link one, and says only checksums', () => {
  // Signing fails open (scripts/ci/sigstore.sh): the release has no SHA256SUMS.sigstore.json then,
  // and a legacy tag rebuild passes no signed flag at all.
  const unsigned = releasePage(false);
  assert.deepEqual(
    unsigned.rows.map((row) => row.file).filter((file) => file.includes('sigstore')),
    [],
  );
  assert.equal(
    unsigned.links.some((link) => link.direct_asset_path === '/SHA256SUMS.sigstore.json'),
    false,
  );
  assert.match(
    unsigned.page,
    /\| Checksums \| \[`SHA256SUMS`\]\([^)]*\/downloads\/SHA256SUMS\) \|/,
  );
  assert.doesNotMatch(
    unsigned.page.slice(0, unsigned.page.indexOf('## 0.18.0')),
    /sigstore|their signature/,
  );

  const signed = releasePage(true);
  assert.ok(signed.rows.some((row) => row.file === 'SHA256SUMS.sigstore.json'));
  assert.ok(signed.links.some((link) => link.direct_asset_path === '/SHA256SUMS.sigstore.json'));
  assert.match(signed.page, /| Checksums and their signature |/);

  // No flag (a legacy tag rebuild, which uploads no bundle): no signature link either.
  const legacy = describeRelease({
    notes: '## 0.18.0',
    image,
    version: '0.18.0',
    prerelease: false,
    projectUrl: 'https://gitlab.com/o/p',
    tag: 'v0.18.0+20261207',
  });
  assert.doesNotMatch(legacy, /sigstore\.json\)/);
});
