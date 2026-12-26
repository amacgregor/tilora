# Release checks

The [assessment](release-assessment.md) and [independent validation](release-validation.md)
describe the tree before remediation. This checklist applies to the current build.

## Build

Use a fresh checkout and Node 24. Run the following on each target OS.

```sh
npm ci
npm audit
npm test
npm run typecheck
npm run lint
npm run package
node scripts/verify-package.cjs
```

Packaging clears dist and leaves release intact. Run `npm run clean` first
when reusing a checkout with older packages. The verifier checks the unpacked
app, preload paths, worker, extension router and five Electron fuses, then
writes release/SHA256SUMS. The integrity fuse has platform-specific support.
Verify the installed code signature separately. The manual or version-tag CI
workflow stores candidate artifacts per OS. It does not publish them.

## Before distribution

- Check the exact commit, refs and files to be exposed. Review the dependency
  audit, release notes, changes in Electron and any adapter patch updates.
- On disposable Debian/Ubuntu machines, inspect the package and its maintainer
  scripts. Exercise fresh install, upgrade, desktop launch, cleanup and removal.
  Confirm sandboxing under both namespace policies. Do not use a launcher
  that falls back to disabling sandboxing.
- Check both Mac architectures with Developer ID signing, notarization and a
  downloaded DMG. Verify Windows x64 NSIS and portable builds on a clean host
  with Authenticode and SmartScreen. Configure signing credentials separately
  in a protected release environment. Keep unsigned builds for testing.
- With disposable data, launch twice, split and close tiles, use the keyboard
  and context menus, switch workspaces, close a window and restart. Test
  cancel, restore and discard separately. Confirm missing profiles do not
  reopen under a different account and that deleted profiles are cleaned
  on the following launch.
- Test Keeper install, popup, update, restart and removal with a test vault.
  Check a separate profile with an unpacked extension. Confirm the two
  profiles cannot share grants, tabs or extension state.
- Generate final checksums after signing and verify them independently.
  A checksum distributed beside a binary can detect corruption but does
  not establish who published it.

## Evidence from the local Linux x64 run

The clean install and audit passed. The build removed a seeded stale overlay.
The Debian archive contained readable PNG icons and the expected helper.
The unpacked executable used an existing system sandbox helper on Xvfb.
A second launch exited while the first stayed running. A disposable MV3
worker queried one tile and opened an extension page. Its frame bridge then
queried two tabs. The unpacked CRX worker also verified and extracted a signed
fixture under Node. These checks did not exercise a real Keeper vault, native
installation, upgrades, Windows or macOS.

## Repeat the logged-out Keeper check

On Linux with Xvfb, a working Chromium sandbox, and network access, run
`npm run build` followed by `node scripts/test-keeper.cjs`. The test builds
a temporary packaged copy with an extra entry point. It answers the install,
session restore and removal dialogs in a disposable profile, downloads the
real Chrome Web Store package and checks the signed extension ID and sign-in
UI. It restarts, checks for updates, removes Keeper, and checks removal on
another launch. It never supplies credentials. The test driver stays out of
the ordinary release package.

Keeper 18.3.1 passed the logged-out check on Linux. Electron reported
unsupported extension permissions and message-channel errors. The welcome
page and email form rendered, but a successful update check with the same
version does not demonstrate a version upgrade. Verify vault login, lock,
autofill, save and logout with a disposable account before recommending use.

To check cross-built application directories without creating installer
checksums, pass them explicitly to the verifier, for example
`node scripts/verify-package.cjs --unpacked release/win-unpacked release/mac release/mac-arm64`.
This checks the packaged files and fuses. Verify signing and installation
on the respective native operating systems.
