# Releasing

Releases are tags on `main`. CI does the rest: images, native downloads, checksums and the GitLab
release with notes.

## Versions

- [Semantic versioning](https://semver.org/). Before 1.0, a minor version may break things; a patch
  never does.
- **What a release holds decides its number.** Any feature (a `feat` commit) since the last tag
  makes it a **minor** release (`0.2.10` to `0.3.0`); only fixes, dependency and version bumps,
  docs and chores make it a **patch** (`0.2.10` to `0.2.11`). From 1.0 on, a breaking change
  (`type!:` or a `BREAKING CHANGE:` footer) makes it a major; before 1.0 it counts as a feature.
  `pnpm release` with no version works this out from the commits, and refuses a version that
  breaks the rule (a major, such as `1.0.0`, is always named by hand).
- The tag carries the date as build metadata: `v0.4.0+20261023`. Images are tagged `0.4.0`, `0.4`
  and `latest` (`+` is not allowed in image tags).
- A pre-release (`0.4.0-rc.1`) gets its exact image tag and its type (`rc`), no `latest`, and is marked as a
  pre-release.
- The version lives in `web/package.json`, `web/src/core/workspace.ts` (`APP_VERSION`),
  `server/Directory.Build.props` and `mobile/android/app/version.properties` (with the Android
  version code that goes with it, [Android](android.md#release-signing)). `pnpm check:version`
  checks they agree, and in a tag pipeline that they match the tag.
- Builds between releases carry the **next** patch, so they sort after the release they follow and
  before the next one: after `0.2.0`, `main` builds `0.2.1-edge.<commit>` and other branches
  `0.2.1-dev.<commit>`. After a pre-release such as `0.3.0-rc.1` they are
  `0.3.0-rc.1.edge.<commit>`. A commit hash of digits only gets a `g` in front
  (`0.4.1-edge.g03262935`): SemVer forbids a leading zero in a numeric part.
  `scripts/build-version.sh` works this out, for CI and for builds by hand
  (`CI_COMMIT_SHORT_SHA=$(git rev-parse --short HEAD) CI_COMMIT_BRANCH=main sh
  scripts/build-version.sh`).
- Bump the version with each release; nothing else moves it. Until something is released, every
  build says the last version (that is how everything up to 0.2.0 said `0.1.0-edge`).

## The changelog

`CHANGELOG.md` is generated from Conventional Commits by [git-cliff](https://git-cliff.org)
(`cliff.toml`): `feat` under **Added**, `fix` under **Fixed**, `perf`, `security`, `docs` and
`refactor` in their own sections; `test`, `ci`, `build`, `chore` and `style` are left out.
Commits marked breaking (`feat!:`, or a `BREAKING CHANGE:` footer with the upgrade steps) are listed
first, under **Breaking changes**, whatever their type. Write commit summaries for the people who
will read the changelog.

Each release adds its own section at the top and leaves the rest as it is. A full release holds
everything since the last full release, so it repeats what its release candidates said; each
release candidate keeps its own section too. `pnpm changelog` shows the section the next release
would add, and changes nothing (it is `pnpm release --dry-run`).

### Compatibility

A release that needs people to update the Android app, or that stops serving old web apps, says
so at the top of its section, under **Compatibility**. The lines come from commit footers:

```text
feat(sync)!: pages carry the server clock

Requires-Android: 0.3.0
Supports-Web: 0.2.9
```

- `Requires-Android: X.Y.Z`: the Android app must be X.Y.Z or newer before this server is
  updated (an older app is signed out until it updates).
- `Supports-Web: X.Y.Z`: the oldest web app this server still serves; an older one updates itself
  on its next load, so this is for people who pin an app build.

Write the footer on the commit that makes it true (the one that changes the sync protocol, the
app's API, or the schema), so the next release carries it. A release without either footer makes
no claim: nothing changed in what it needs.

## Making a release

A release is one image, built once. Nothing is rebuilt when it is published.

1. **Prepare.** On any green `main` pipeline, press `prepare-release` (set `RELEASE_VERSION` to name
   a pre-release or a major), or on your own machine run:

   ```bash
   pnpm release --dry-run               # the version the commits call for, and the changelog section
   git switch -c release/0.4.0
   pnpm release --any-branch --no-tag   # bump versions, copy the docs, add the changelog section, commit
   git push -u origin release/0.4.0     # and open the merge request, titled chore(release): 0.4.0
   ```

2. **Merge the release merge request.** It runs `release-guard`, `docs` and `approval`, and no test
   suites: the guard fails unless it holds only the version, the changelog and the docs copy, so
   its tree is the last tested one.
3. **Look at the test server.** The merge's pipeline builds the one image, stamped exactly `0.4.0`,
   runs `e2e-server` against it and puts it on the test server. It also builds the native downloads
   and the signed APK, from the web app inside that image, so you can try the APK before publishing.
4. **Press `cut-release`** on that pipeline when you are happy. It checks the commit, the image and
   that the test server took it, then creates the tag `v0.4.0+<date>` and the whole release page in
   one call, as whoever pressed it. Only someone allowed to create `v*` tags can.
5. **The tag's pipeline** builds nothing. `promote-image` puts `:0.4.0`, `:0.4` and `:latest` on the
   digest step 3 built, by copying its manifest, and refuses an image stamped with another version
   or commit. `dockerhub-image` then copies that same digest to Docker Hub (`hambone0/pecklist`)
   under the same three names and checks the digest there; if Docker Hub is down it fails on its
   own and holds nothing up. The docs site moves to this version, and the demo follows. The mirror
   carries the tag to GitHub, where a workflow makes the matching release page with links to the
   files here.

A pre-release (`0.4.0-rc.1`) goes the same way, without `:latest`, the docs copy or the demo. It
gets its exact tag and its type, `:rc` (or `:beta`, `:alpha`), which holds the newest of that type.
Docker Hub gets the same two names. It is
dated just before the newest full release, each one a second after the last, so the page lists them
newest first under that release. They show a Historical release badge: GitLab's latest release link
goes by date, and the update notice and the install docs read that link. The page's text says when
it was really published. Giving pre-releases their real date would move that link to them, and
installed servers would offer every release candidate as an update.

If the image is wrong on the test server, do not cut it. Fix it on `main` and prepare again: a
version that was never cut is prepared again rather than skipped over. Two builds may then say
`0.4.0`, and only the one you cut gets the name.

A newer merge can overtake a release commit's `deploy-test`. `cut-release` then says so: retry
`deploy-test` on the release commit, which reuses the image.

Re-running a job of the tag's pipeline is safe: `promote-image` and `dockerhub-image` copy the same
bytes again.
The release page starts with a short table of the downloads most people want (Windows, Android, the
Linux AppImages, the image, the checksums), then the notes, and its Assets list has every file
except the Google Play bundle, which stays in the package registry. The docs'
[Downloads](../install/downloads.md) page lists every file of the docs version's own release (Next:
the newest release, a release candidate included), made at docs build time from the release's links
(`website/src/remark/downloads.js`); the install guides' commands follow the same release. The docs
site is built again for each release and release candidate tag, so Next stays current.

Each download's name carries its version (`pecklist-android-0.8.0.apk`). Its `latest` link does not,
so the newest release's files are always at
`https://gitlab.com/killswitch10/pecklist/-/releases/permalink/latest/downloads/<file>`, with `<file>`
as `pecklist-android.apk`, `pecklist-server-linux-x64-portable.tar.gz`, `pecklist_amd64.deb`
(saved as `pecklist_0.8.0_amd64.deb`), `pecklist.x86_64.rpm` (saved as `pecklist-0.8.0.x86_64.rpm`),
and so on. `SHA256SUMS` lists each file both ways.

The `packages` job builds them all (`scripts/package.sh`): the deb and rpm packages with
[nFPM](https://nfpm.goreleaser.com/) from `packaging/linux/`, and the portable archives.
`package-test` then installs, upgrades and removes the packages in clean Debian, Ubuntu, Fedora,
AlmaLinux and openSUSE containers with systemd running (`scripts/ci/package-test.sh`); a release's
downloads wait for it. The upgrade starts from the latest release's own packages, the ones people
have installed: `scripts/ci/package-previous.sh` downloads them from its release page, after
checking its `SHA256SUMS` against the Sigstore signature ([verifying](../install/verifying.md)) and
each package against `SHA256SUMS`. A latest release without a signature (made while Sigstore was
down) or with this build's own version (the job run again after its release is out) is passed over
for the newest earlier signed one, and the job log says which. A signature that does not verify
always fails the job. Debian starts from a portable install instead, which the new
package takes over. `package-test-arm64` runs the arm64 ones under QEMU. It is allowed to fail:
on a runner without arm64 binfmt it stops at once and shows orange. Both wait for `e2e`, so they
never load the runner at the same time. A merge request that changes the packaging runs them all
for Linux. Locally, with Docker and the packages in `dist/`:
`sh scripts/ci/package-previous.sh dist/test <version>`, then
`sh scripts/ci/package-test.sh dist debian ubuntu`.

### Signatures

The release commit's pipeline signs with Sigstore, keyless, as the pipeline's own GitLab identity
(`.gitlab-ci.yml` on `main`), through one script, `scripts/ci/sigstore.sh`:

- `upload-downloads` signs `SHA256SUMS` exactly as the release page serves it, and uploads
  `SHA256SUMS.sigstore.json` beside it. That one signature covers every download. `cut-release`
  links the bundle, and mentions it on the page, only when it is there.
- `sign-image` signs the image by its digest, so the tags `promote-image` adds later and the Docker
  Hub copies (`dockerhub-image` copies the signature with the image) carry it too.

Each signature is checked straight after, with the identity the
[verifying](../install/verifying.md) page gives. Sigstore being down never holds a release up: the
script tries three times, then prints `NOT SIGNED:` and the reason. `upload-downloads` then goes on
without the bundle and `sums-signed` turns yellow; `sign-image` turns yellow itself and leaves no
`IMAGE_SIGNED` marker. Either way the release can still be cut, and `cut-release` writes on its page
which part is signed and which is not, so a missing bundle never looks like a removed one. Retry the
job before pressing `cut-release` to sign it after all; a release cut unsigned stays unsigned.
Only `upload-downloads` and `sign-image` get the identity token: the identity people check covers any
job of a `main` pipeline that has one, so never give it to a job that installs dependencies. The cosign version and its checksums are pinned at the
top of the script. Using Sigstore's public service accepts its terms of use, and each signature,
naming the project and the pipeline, goes into its public transparency log for good.

The Windows installer (`pecklist-setup-x64.exe`, saved as `pecklist-setup-0.8.0-x64.exe`) comes from
the portable Windows downloads: `windows-installer` compiles `packaging/windows/pecklist.iss` with
[Inno Setup](https://jrsoftware.org/isinfo.php) under Wine (`ci/innosetup.Dockerfile`,
`scripts/ci/windows-installer.sh`). `windows-test` then installs it silently on GitLab's hosted
Windows runner, uses it, installs over it and uninstalls it (`scripts/ci/windows-test.ps1`); a
final release's downloads wait for it too. A release candidate does not run it by itself, as it
uses the account's compute minutes: press `windows-test-candidate` on the candidate's pipeline to
try the installer before the final release. It is not code-signed. On a final release, `winget-drafts` writes
the two winget manifests (`PeckList.PeckList` and `PeckList.CLI`) into its artifacts, laid out as
[winget-pkgs](https://github.com/microsoft/winget-pkgs) has them, for the pull request there.

## Production

Only a release reaches production. Its tag's pipeline has a `deploy-prod` button, pressed by hand,
never automatic, and a pre-release does not have one. The deployment pipeline then checks who pressed
it, that the release exists and names this digest, and that the registry agrees, before it contacts
the host. It trials the image on a copy of the live data and only then deploys. A failure before
that leaves production untouched.

To roll back, press `deploy-prod` on an older release's pipeline. If the schema changed since, the
trial fails, because an older server refuses a database a newer one upgraded: going back then means
restoring a snapshot ([upgrading](../guides/upgrading.md#if-something-goes-wrong)).

### If the new way fails

Set the CI/CD variable `LEGACY_TAG_BUILD=true` and push a tag made with `pnpm release:tag`, and the
tag's pipeline builds and publishes everything itself, as it used to. That image is then not the
one the test server ran.

## Checklist

- [ ] The pipeline on `main` is green.
- [ ] Breaking changes have upgrade steps in their commit footers (they become the notes), and
      `Requires-Android` / `Supports-Web` footers where the apps are affected.
- [ ] Schema changes have a note in `docs/migrations/`.
- [ ] After the tag pipeline: the release page, `docker pull ...:X.Y.Z` has the digest on the page,
      and a native download's `pecklist --version`.
- [ ] The APK installs over the previous release on a phone (same signing key, higher version code).
- [ ] Google Play: upload `pecklist-play-X.Y.Z.aab` in Play Console, by hand (it is not on the release page: take it from
      the package registry, `packages/generic/pecklist/X.Y.Z-<commit>/`)
      for now ([Android](android.md#google-play)). Play refuses a version code it has had, so only
      release and rc bundles go there.
- [ ] For F-Droid (a final release): the SHA-256 of
      `packages/generic/pecklist/X.Y.Z/pecklist-android-X.Y.Z.apk` matches the APK's line in the
      release's signed `SHA256SUMS` (anyone with Developer access or a pipeline token could write
      that path), and the Node version in the F-Droid recipe is still the one `node:26-bookworm-slim`
      gives (`docker run --rm node:26-bookworm-slim node -v`), with its checksum from nodejs.org.
- [ ] A final release: the winget manifests from `winget-drafts` go to winget-pkgs as a pull request.
