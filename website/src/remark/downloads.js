// Downloads that follow the docs version. A docs version links its own release's files: 0.17.0's
// pages give 0.17.0's, and Next (main) gives the newest release, a release candidate included.
//
// At build time, one request to the project's public release list (no token), then:
//   - a code block tagged `downloads` (docs/install/downloads.md) becomes that release's tables,
//     made from the release's own links, so an older release shows only the files it had;
//   - the `releases/permalink/latest/downloads` address in the install guides' commands becomes
//     `releases/<this release's tag>/downloads`, which serves the same unversioned file names;
//   - a link to the release list becomes a link to this release's page.
// When the list can't be read (offline, GitLab down) the build still passes: the commands keep their
// `latest` address, the Downloads page says where the release page is, and the log says so.
import { existsSync } from 'node:fs';
import { join } from 'node:path';

const PROJECT = 'killswitch10%2Fpecklist';

/**
 * Newest first, by version: 0.18.0 before 0.18.0-rc.3 before 0.18.0-rc.1 before 0.17.0. Not by date:
 * a release candidate's dates are set back or made again in a batch, so they say nothing of order.
 */
const key = (release) => {
  const match = /^v(\d+)\.(\d+)\.(\d+)(?:-rc\.(\d+))?\+(\d+)/.exec(release.tag_name);
  if (!match) return [0, 0, 0, 0, 0];
  const [major, minor, patch, rc, date] = match
    .slice(1)
    .map((part) => (part === undefined ? Infinity : Number(part)));
  return [major, minor, patch, rc, date];
};
const byNewest = (a, b) => {
  const [x, y] = [key(a), key(b)];
  for (let i = 0; i < x.length; i += 1)
    if (x[i] !== y[i]) return y[i] - x[i] || (x[i] > y[i] ? -1 : 1);
  return 0;
};

let listing;

/** The release list, once per build. Rejects when it can't be read. */
export function releaseList(api, fetchImpl = fetch) {
  listing ??= (async () => {
    const all = [];
    for (let page = 1; page <= 5; page += 1) {
      const response = await fetchImpl(
        `${api}/projects/${PROJECT}/releases?per_page=100&page=${page}`,
        {
          signal: AbortSignal.timeout(20_000),
        },
      );
      if (!response.ok) throw new Error(`the release list answered ${response.status}`);
      const batch = await response.json();
      all.push(...batch);
      if (batch.length < 100) break;
    }
    return all;
  })();
  return listing;
}

/** Forget the list (tests). */
export const resetReleaseList = () => {
  listing = undefined;
};

/** The release a docs version points at: its own, or for Next (version undefined) the newest. */
export function releaseFor(releases, version) {
  const own = version
    ? releases.filter((release) => release.tag_name.startsWith(`v${version}+`))
    : [...releases];
  return own.sort(byNewest)[0];
}

/** `{ tag, version, files, image }`: the release's page, files and image, in the shape the page needs. */
export function describe(release) {
  const links = release.assets?.links ?? [];
  const files = links
    .map((link) => {
      const url = link.direct_asset_url || link.url;
      return { url, asset: decodeURIComponent(url.split('/').pop()), name: link.name };
    })
    .filter(({ asset, name }) => !/^image-digest$/.test(name) && !asset.endsWith('.aab'));
  const digest = links.find((link) => link.name === 'image-digest')?.url ?? '';
  const image = /^https:\/\/([^@]+)@sha256:/.exec(digest)?.[1];
  const tag = release.tag_name;
  return {
    tag,
    version: /^v(.+?)\+/.exec(tag)?.[1] ?? tag,
    files,
    image,
    prerelease: tag.includes('-'),
  };
}

/** What a file is, for the "All files" table; '' for one this doesn't know. */
export function whatIs(asset) {
  const arch = (name) =>
    name === 'amd64' || name === 'x64' || name === 'x86_64' ? 'x64' : 'arm64';
  const os = (name) => (name === 'win' ? 'Windows' : 'Linux');
  let match;
  if (asset === 'pecklist-setup-x64.exe')
    return 'Windows installer: the server as a Windows service, and the command line';
  if (asset.endsWith('.apk')) return 'Android app';
  if ((match = /^pecklist-(server|cli)-linux-(x64|arm64)\.AppImage$/.exec(asset)))
    return `${match[1] === 'cli' ? 'Command line' : 'Server'}, AppImage for Linux ${match[2]}`;
  if ((match = /^pecklist(-cli)?_(amd64|arm64)\.deb$/.exec(asset)))
    return `${match[1] ? 'Command line' : 'Server'}, Debian and Ubuntu package for ${arch(match[2])}`;
  if ((match = /^pecklist(-cli)?\.(x86_64|aarch64)\.rpm$/.exec(asset)))
    return `${match[1] ? 'Command line' : 'Server'}, Fedora, RHEL and openSUSE package for ${arch(match[2] === 'x86_64' ? 'x64' : 'arm64')}`;
  if (
    (match =
      /^pecklist-(?:(server|cli)-)?(linux|win)-(x64|arm64)(?:-portable)?\.(?:tar\.gz|zip)$/.exec(
        asset,
      ))
  )
    return `${match[1] === 'cli' ? 'Command line' : 'Server'}, portable, ${os(match[2])} ${match[3]}`;
  if (asset === 'SHA256SUMS') return 'The checksum of every file, to compare with yours';
  if (asset === 'SHA256SUMS.sigstore.json') return 'Its signature, from the release pipeline';
  return '';
}

/** The order files are listed in: what most people want first. */
const rank = (asset) => {
  const order = [
    /^pecklist-setup/,
    /\.apk$/,
    /^pecklist-server-linux-.*AppImage$/,
    /^pecklist_/,
    /^pecklist\./,
    /^pecklist-(server-)?(linux|win)-/,
    /^pecklist-cli-linux-.*AppImage$/,
    /^pecklist-cli_/,
    /^pecklist-cli\./,
    /^pecklist-cli-/,
    /^SHA256SUMS$/,
  ];
  const index = order.findIndex((pattern) => pattern.test(asset));
  return index === -1 ? order.length : index;
};

// mdast builders: the page is made as a syntax tree, since a plugin runs after Docusaurus has
// turned the .md links of the page itself into routes.
const text = (value) => ({ type: 'text', value });
const code = (value) => ({ type: 'inlineCode', value });
const link = (url, ...children) => ({ type: 'link', url, children });
const para = (...children) => ({ type: 'paragraph', children });
const heading = (value) => ({ type: 'heading', depth: 2, children: [text(value)] });
const row = (...cells) => ({
  type: 'tableRow',
  children: cells.map((cell) => ({ type: 'tableCell', children: cell })),
});
const table = (...rows) => ({
  type: 'table',
  align: rows[0].children.map(() => null),
  children: rows,
});

/**
 * The page's content for one release.
 * @param {ReturnType<typeof describe>} release
 * @param {{ repo: string, base: string, has: (doc: string) => boolean, isNext: boolean }} where
 */
export function downloadsPage(release, { repo, base, has, isNext }) {
  const url = (asset) => release.files.find((file) => file.asset === asset)?.url;
  const guide = (doc, label) => (has(doc) ? [link(`${base}${doc}/`, text(label))] : [text('')]);
  const page = `${repo}/-/releases/${encodeURI(release.tag)}`;
  const nodes = [
    para(
      text(
        isNext
          ? `Next documents the code on main. These files are the newest release, ${release.version}`
          : `These are the files of PeckList ${release.version}`,
      ),
      text(' ('),
      link(page, text('release page and notes')),
      text(').'),
    ),
  ];
  if (release.prerelease) {
    nodes.push(
      para(
        text(
          'This is a release candidate: try it, but keep using the latest release for real data.',
        ),
      ),
    );
  }

  const picks = [];
  const add = (wanted, asset, label, ...then) => {
    const href = url(asset);
    if (href) picks.push(row([text(wanted)], [link(href, text(label ?? asset))], then));
  };
  add(
    'Run the server on Windows',
    'pecklist-setup-x64.exe',
    undefined,
    ...guide('install/windows', 'Windows'),
  );
  add(
    'Use PeckList on an Android phone',
    'pecklist-android.apk',
    undefined,
    ...guide('using/android-app', 'Android app'),
  );
  add(
    'Try the server on a Linux desktop (x64)',
    'pecklist-server-linux-x64.AppImage',
    undefined,
    ...guide('install/appimage', 'AppImage'),
  );
  add(
    'Try the server on a Linux desktop (arm64)',
    'pecklist-server-linux-arm64.AppImage',
    undefined,
    ...guide('install/appimage', 'AppImage'),
  );
  if (release.image) {
    picks.push(
      row(
        [text('Run the server in Docker')],
        [code(`docker pull ${release.image}`)],
        [
          ...guide('install/docker', 'Docker'),
          ...(has('install/docker-compose')
            ? [text(', '), link(`${base}install/docker-compose/`, text('Docker Compose'))]
            : []),
        ],
      ),
    );
  }
  if (picks.length > 0) {
    nodes.push(
      heading('Pick yours'),
      table(row([text('I want to')], [text('Download')], [text('Then')]), ...picks),
    );
  }

  const rows = [...release.files]
    .sort((a, b) => rank(a.asset) - rank(b.asset) || a.asset.localeCompare(b.asset))
    .map((file) =>
      row([link(file.url, text(file.name.replace(/ \(.*\)$/, '')))], [text(whatIs(file.asset))]),
    );
  nodes.push(heading('All files'), table(row([text('File')], [text('What')]), ...rows));

  const linux = [
    'install/debian-ubuntu',
    'install/fedora-rhel-opensuse',
    'install/linux',
    'install/arch',
  ].filter(has);
  if (linux.length > 0) {
    nodes.push(
      para(
        text('Installing the Linux packages and the portable server: '),
        ...linux.flatMap((doc, index) => [
          ...(index > 0 ? [text(', ')] : []),
          link(
            `${base}${doc}/`,
            text(
              {
                'install/debian-ubuntu': 'Debian and Ubuntu',
                'install/fedora-rhel-opensuse': 'Fedora, RHEL and openSUSE',
                'install/linux': 'Linux, portable',
                'install/arch': 'Arch Linux',
              }[doc],
            ),
          ),
        ]),
        text('.'),
      ),
    );
  }
  if (has('install/verifying')) {
    nodes.push(
      para(
        link(`${base}install/verifying/`, text('Verifying downloads and images')),
        text(' shows how to check a file.'),
      ),
    );
  }
  return nodes;
}

/** The page when the release list could not be read. */
export const fallbackPage = (repo) => [
  para(
    text('The files of every release are on its page in the '),
    link(`${repo}/-/releases`, text('release list')),
    text('.'),
  ),
];

function find(node, test, found = []) {
  if (test(node)) found.push(node);
  for (const child of node.children ?? []) find(child, test, found);
  return found;
}

/**
 * @param {{ root: string, repo: string, api?: string, versions: string[] }} options
 *   `versions` is website/versions.json: its first entry is the docs at the site's root.
 */
export default function downloads({
  root,
  repo,
  api = process.env.CI_API_V4_URL ?? 'https://gitlab.com/api/v4',
  versions,
}) {
  const permalink = `${repo}/-/releases/permalink/latest/downloads`;
  return async (tree, file) => {
    const path = (file.path ?? '').replaceAll('\\', '/');
    const own = /\/versioned_docs\/version-([^/]+)\//.exec(path);
    const version = own?.[1];
    const docsDir = own
      ? join(root, 'website', 'versioned_docs', `version-${version}`)
      : join(root, 'docs');

    const marker = find(tree, (node) => node.type === 'code' && node.lang === 'downloads');
    const old = find(
      tree,
      (node) =>
        (typeof node.value === 'string' && node.value.includes(permalink)) ||
        (node.type === 'link' &&
          (node.url.includes(permalink) || node.url === `${repo}/-/releases`)),
    );
    if (marker.length === 0 && old.length === 0) return;

    let release;
    try {
      release = releaseFor(await releaseList(api), version);
      if (!release) throw new Error(`no release found for ${version ?? 'Next'}`);
    } catch (error) {
      console.warn(`[downloads] ${path}: ${error.message}; linking the release list instead.`);
    }

    const prefix =
      version === undefined ? '/next/' : version === versions[0] ? '/' : `/${version}/`;
    const has = (doc) =>
      existsSync(join(docsDir, `${doc}.md`)) || existsSync(join(docsDir, `${doc}.mdx`));
    const info = release ? describe(release) : undefined;
    const base = `${repo}/-/releases/${info?.tag}/downloads`;

    const replace = (value) => value.replaceAll(permalink, base);
    for (const node of old) {
      if (!info) continue;
      if (typeof node.value === 'string') node.value = replace(node.value);
      if (node.type === 'link') {
        node.url =
          node.url === `${repo}/-/releases` ? `${repo}/-/releases/${info.tag}` : replace(node.url);
      }
    }
    const replacement = info
      ? downloadsPage(info, { repo, base: prefix, has, isNext: version === undefined })
      : fallbackPage(repo);
    const parents = find(tree, (node) =>
      (node.children ?? []).some((child) => marker.includes(child)),
    );
    for (const parent of parents) {
      parent.children = parent.children.flatMap((child) =>
        marker.includes(child) ? replacement : [child],
      );
    }
  };
}
