# Independent Release Assessment of Tilora

- **Date:** 2026-12-26
- **Assessed revision:** `583db9f` (`main`) plus uncommitted working tree
- **Release goals:**
  1. Make the repository public.
  2. Build an installable local binary across multiple machines.

---

> Historical assessment before remediation. See [validation](release-validation.md) and the [current release checks](release.md).

## Executive Verdict

| Release Goal | Verdict | Primary Blockers |
|---|---|---|
| **1. Make repository public** | **NO-GO** | Large dirty working tree (36 modified/deleted + 9 untracked source files), **178 MB** of unrelated assets in `output/`, missing `LICENSE` / OSS metadata, and dead legacy code (`view-manager.ts`, `ipc.ts`, stale design docs). |
| **2. Local installable binary across multiple machines** | **NO-GO** | Missing all platform icon assets referenced by `electron-builder.json`, uncleaned `dist/` leaking deleted files into `app.asar`, no `requestSingleInstanceLock()`, no Electron Fuses, unverified packaged extension preloads, and Linux AppImage / macOS Gatekeeper constraints. |

**Overall engineering quality:** The core architecture is noticeably stronger than typical Electron apps. Tile isolation, IPC sender authentication, CRX3 cryptographic verification, and empirical performance benchmarking show solid engineering discipline. The blockers are almost entirely **release/packaging readiness, extension-adapter boundaries, and repository hygiene**, not architectural rot.

---

## Verification Baseline

Executed directly against the working tree on Node `v24.18.0`, npm `11.16.0`:

- **Unit tests (`npm test`):** **28/28 passed** (`tests/extensions.test.cjs`, `tests/security.test.cjs`, `tests/workspaces.test.cjs`, 287 ms).
- **Lint (`npm run lint`):** **0 errors, 0 warnings**.
- **Typecheck (`npx tsc --noEmit`):** **0 errors**.
- **Production dependency audit (`npm audit --omit=dev`):** **0 vulnerabilities** (5 production packages).
- **Full dependency audit (`npm audit`):** **16 dev-only vulnerabilities** (1 critical: `cross-spawn`; 5 high: `tar`, `domutils`, `htmlparser2`, `renderkid`, `css-select`; 9 moderate: `electron-builder`, `app-builder-lib`, `dmg-builder`, `electron-builder-squirrel-windows`, `axios`, `semver`, `css-what`, `html-webpack-plugin`, `pretty-error`; 1 low: `minimatch`).
- **Secrets / credential scan:** Clean across tracked files and full git history (no tokens, keys, or hardcoded personal paths).

### Verification Gaps (Not Executed)

- Did not build or launch a packaged `electron-builder` binary (`.deb`, `AppImage`, `.dmg`, `.exe`) on a live desktop, so packaged `app.asar` preload resolution and OS-level installer behavior remain unverified end-to-end.
- Did not re-run the Linux GPU/video benchmark (`scripts/benchmark-workspaces.cjs`); performance figures cited below come from the recorded Nov 23 benchmark artifacts.

---

## 1. Security Assessment

### What Is Strong

- **Process & renderer isolation:** Workspace windows ([`src/main/window-manager.ts`](../src/main/window-manager.ts#L95-L100)), tile views ([`src/main/tile-view-manager.ts`](../src/main/tile-view-manager.ts#L126-L133)), and extension popups ([`src/main/extension-manager.ts`](../src/main/extension-manager.ts#L297)) enforce `nodeIntegration: false`, `contextIsolation: true`, and `sandbox: true`.
- **Authenticated UI IPC:** [`src/main/trusted-ui.ts`](../src/main/trusted-ui.ts#L1-L29) binds each IPC channel to the exact registered `WebContents`, `mainFrame`, `file://` URL, and role (`workspace` / `selector`), while [`src/main/ipc-tile-bridge.ts`](../src/main/ipc-tile-bridge.ts#L34-L78) enforces per-window tile ownership and integer coordinate bounds.
- **Strict UI CSP:** Both [`src/renderer/index.html`](../src/renderer/index.html#L6) and [`src/renderer/profile-selector.html`](../src/renderer/profile-selector.html#L6) enforce `default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; base-uri 'none'; form-action 'none';`.
- **Protocol & permission containment:** `allowedTileUrl` ([`src/main/tile-view-manager.ts`](../src/main/tile-view-manager.ts#L48-L51)) restricts tiles to `http:`, `https:`, and `about:blank` across navigation, redirects, window-open, and `webRequest.onBeforeRequest`. [`src/main/site-permissions.ts`](../src/main/site-permissions.ts#L1-L59) is default-deny, main-frame-only, same-origin, focused-view-only, and session-scoped.
- **CRX3 signature verification:** [`src/main/crx-package.ts`](../src/main/crx-package.ts#L32-L87) cryptographically verifies the CRX3 developer proof against the pinned store ID, blocks symlinks and path traversal, and runs unpacking in a separate `worker_threads` worker ([`src/main/crx-worker.ts`](../src/main/crx-worker.ts)).

### Findings

1. **[HIGH] `electron-chrome-extensions` IPC router does not authenticate `senderFrame` against `extensionId`**
   - **Where:** [`src/main/extension-manager.ts`](../src/main/extension-manager.ts#L116-L175) and `node_modules/electron-chrome-extensions/dist/cjs/index.js` (`onRouterMessage`, `onRemoteMessage`, `onExtensionMessage`).
   - **Issue:** Tilora strips `crx-mv2-preload` from web pages and restricts `crx-mv3-preload` to `chrome-extension://*/*`. However, `electron-chrome-extensions` registers global `ipcMain.handle('crx-msg', ...)` and `ipcMain.handle('crx-msg-remote', ...)` handlers that trust the caller-supplied `extensionId` and `sessionPartition` without validating `event.senderFrame.url`.
   - **Impact:** Any unpacked extension loaded into the same profile as Keeper (or any compromised renderer with `ipcRenderer` access) can invoke `crx-msg` impersonating Keeper's `extensionId` (`bfogiafebfohielmmehodmfbbebbbpei`), or invoke `crx-msg-remote` (`allowRemote: true, extensionContext: false`) against `browserAction.*` handlers in other profiles.
   - **Fix:** Wrap or patch the adapter's IPC router to verify `event.senderFrame.url` origin equals `chrome-extension://<extensionId>`, disable `crx-msg-remote` (Tilora does not use `<browser-action-list>`), and document/enforce separation between password managers and unpacked extensions.

2. **[HIGH] No Electron Fuses configured for packaged binaries**
   - **Where:** [`electron-builder.json`](../electron-builder.json), [`package.json`](../package.json).
   - **Issue:** Distributed Electron binaries default to `RunAsNode=true`, `EnableNodeOptionsEnvironmentVariable=true`, `EnableNodeCliInspectArguments=true`, `EnableEmbeddedAsarIntegrityValidation=false`, and `OnlyLoadAppFromAsar=false`.
   - **Impact:** Local processes can abuse the installed Tilora binary via `ELECTRON_RUN_AS_NODE=1`, `NODE_OPTIONS`, or `--inspect` (particularly serious on macOS where TCC permissions attach to the binary), or tamper with `app.asar`.
   - **Fix:** Add `@electron/fuses` via an `electron-builder` `afterPack` hook flipping all five fuses to hardened production values.

3. **[MEDIUM] ZIP-bomb decompression check trusts declared header size in `crx-package.ts`**
   - **Where:** [`src/main/crx-package.ts`](../src/main/crx-package.ts#L67-L79), [`src/main/crx-downloader.ts`](../src/main/crx-downloader.ts#L38).
   - **Issue:** Line 68 checks `entry.header.size` (untrusted ZIP metadata) before calling `entry.getData()`, without verifying the actual decompressed `Buffer.length`. Line 78 also writes the patched `manifest.json` without `{ mode: 0o600 }`, and `crx-downloader.ts:38` creates the version parent directory without `{ mode: 0o700 }`.
   - **Fix:** Enforce a hard cap on actual decompressed bytes (or stream-inflate with a byte counter) and pass explicit `0o600`/`0o700` file/directory modes consistently.

4. **[MEDIUM] Unvalidated profile IPC inputs, non-atomic writes, and orphaned profile data on delete**
   - **Where:** [`src/main/profile-manager.ts`](../src/main/profile-manager.ts#L70-L80), [`src/main/profile-manager.ts`](../src/main/profile-manager.ts#L118-L169), [`src/main/index.ts`](../src/main/index.ts#L91-L106).
   - **Issue:**
     - `saveProfiles()` uses non-atomic `fs.writeFileSync` with default umask (unlike `persistence.ts`, which uses atomic temp-file + rename + `0o600`).
     - `PROFILE_CREATE` and `PROFILE_UPDATE` accept unvalidated `name` and `color` strings from IPC (later written into CSS `--profile-color`).
     - `deleteProfile()` removes only the metadata entry in `tilora-profiles.json`; it does not clear the Chromium session partition (`Partitions/tilora-profile-<id>`), cookies, or installed extension vault data on disk.
   - **Fix:** Validate `name` (trimmed length cap) and `color` (`/^#[0-9a-f]{6}$/i`), use atomic `0o600` writes, and clear/delete session storage on profile deletion (refusing deletion while windows for that profile are open).

5. **[MEDIUM] Legacy `save-app-state` IPC still exposed & dev/build toolchain advisories**
   - **Where:** [`src/main/index.ts`](../src/main/index.ts#L43-L53), [`src/main/preload.ts`](../src/main/preload.ts#L53-L54).
   - **Issue:** `save-app-state` remains callable from the renderer even though it was replaced by `save-workspaces` / `flush-workspaces` and lacks the workspace validation in `saveWorkspaceUpdate`. Additionally, 16 dev/build vulnerabilities (`cross-spawn` critical on Windows, `tar` high, `electron-builder` moderate) exist in `devDependencies` executed during packaging.
   - **Fix:** Remove the unused `save-app-state` handler and preload method; update/override build tooling dependencies (`cross-spawn`, `tar`, `minimatch` override) prior to Windows/CI release builds.

6. **[LOW] Minor defense-in-depth items**
   - [`src/main/profile-selector.ts`](../src/main/profile-selector.ts#L61-L65) omits explicit `sandbox: true` (safe today due to Electron 45 defaults, but inconsistent with every other window).
   - [`src/main/index.ts`](../src/main/index.ts#L18) sets `autoplay-policy=no-user-gesture-required` globally across all websites (intentional for YouTube/dashboard tiles, worth documenting as a privacy/UX trade-off).
   - [`src/main/menus.ts`](../src/main/menus.ts#L166-L169) exposes `Inspect Tilora Interface` (`F12`) on the privileged UI renderer in packaged builds (fine for power users, worth confirming intentional).

---

## 2. Performance Assessment

### What Is Strong (Backed by Benchmarks)

- **Measured discipline:** [`output/playback-benchmark-2026-11-23.json`](../benchmarks/playback-benchmark-2026-11-23.json) and [`output/workspace-lifecycle-2026-11-23.json`](../benchmarks/workspace-lifecycle-2026-11-23.json) document verified wins:
  - Eliminated idle focus spin (3,097 events / 4.29 CPU-s per 4s → **0 events / 0.0076 CPU-s**).
  - Clean renderer teardown on workspace switch and tile close (`0` leaked renderers, ~384 MiB RSS reclaimed immediately).
  - Zero JS/DOM leak across 66 workspace switch pairs (`browserHeapMiB: 5.0`, `uiHeapMiB: 1.0`, `nodes: 91`, `jsEventListeners: 11`, `webContents: 2`).
  - Median 4-tile loopback restore latency: **139.9 ms** (focused tile), **165.9 ms** (all 4 tiles).
- **Good hot-path engineering:** Batched bounds IPC ([`src/renderer/layout/tile-manager.ts`](../src/renderer/layout/tile-manager.ts#L566-L625)), rAF-throttled resize ([`src/renderer/layout/tile-manager.ts`](../src/renderer/layout/tile-manager.ts#L68-L73)), coalesced async disk writes ([`src/main/persistence.ts`](../src/main/persistence.ts#L199-L236)), lazy-loaded `electron-chrome-extensions`, and worker-thread CRX unpacking.

### Findings

1. **[MEDIUM] Full OS application menu rebuilt twice on every page load**
   - **Where:** [`src/main/menus.ts`](../src/main/menus.ts#L253-L266).
   - **Issue:** `structureKey` includes `state.loading`, `state.muted`, and `state.zoomed`. Because `did-start-loading` → `did-stop-loading` toggles `state.loading` on every navigation, Tilora calls `Menu.buildFromTemplate()` + `Menu.setApplicationMenu()` twice per page load solely to swap `"Reload Tile"` ↔ `"Stop Loading"`.
   - **Impact:** Unnecessary main-process and GTK/macOS menu bar churn on every navigation (even when the Linux/Windows menu bar is auto-hidden).
   - **Fix:** Keep static labels in the menubar template (the toolbar popup is already built on demand in `APP_SHOW_MENU`), removing `state.loading` (and ideally `state.muted`/`state.zoomed`) from `structureKey`.

2. **[MEDIUM] Continuous 1 Hz `fs.watchFile` polling on Linux**
   - **Where:** [`src/main/pane-theme.ts`](../src/main/pane-theme.ts#L22-L44).
   - **Issue:** `watchFile(file, { persistent: false, interval: 1000 }, reload)` wakes the main process every second indefinitely on Linux—even when `~/.config/theme/colors.ini` does not exist.
   - **Fix:** Use event-driven `fs.watch` on the parent directory (when present) or only enable polling when `TILORA_THEME_FILE` is explicitly set or the file exists at startup.

3. **[MEDIUM] Default-on YouTube H.264 override penalizes modern hardware across machines**
   - **Where:** [`src/main/site-permissions.ts`](../src/main/site-permissions.ts#L21-L23), [`src/main/youtube-h264-preload.ts`](../src/main/youtube-h264-preload.ts#L1-L24).
   - **Issue:** Forcing H.264 cut CPU by 85% on a 2017 Radeon RX 580 (lacking hardware VP9/AV1 decode). On modern machines (Apple Silicon, Intel Gen11+, AMD RDNA2+, NVIDIA RTX 30+) that decode VP9/AV1 in hardware, this silently caps YouTube at **1080p SDR** (blocking 1440p/4K/HDR) with no UI toggle—only `TILORA_YOUTUBE_H264=0`.
   - **Fix:** Expose a per-machine preference/menu toggle (defaulting to hardware-native codecs, or explicitly opt-in `"Prefer H.264 on YouTube"`).

4. **[MEDIUM] Workspace switching destroys all views (no LRU warm cache)**
   - **Where:** [`src/renderer/layout/tile-manager.ts`](../src/renderer/layout/tile-manager.ts#L1037-L1080).
   - **Issue:** Switching workspaces destroys every `WebContentsView` and reloads every URL from scratch on return. This maximizes memory reclamation, but loses unsaved form input, scroll/SPA state, and incurs full network reload latency when toggling between two active workspaces.
   - **Recommendation:** Not a release blocker and clearly an intentional trade-off today, but document this behavior clearly in the README and consider a configurable keep-alive / LRU policy post-v0.1.

5. **[LOW] Minor lookup inefficiencies**
   - [`src/main/tile-view-manager.ts`](../src/main/tile-view-manager.ts#L399-L406) (`findTileByWebContents`) and [`src/main/window-manager.ts`](../src/main/window-manager.ts#L179-L186) (`getWindowByBrowserWindow`) do linear `Map` scans; `WeakMap` lookups make both O(1).

---

## 3. Repository Hygiene & Public Release Readiness (Goal 1)

### Release Blockers

1. **[BLOCKER] Uncommitted working tree & branch drift**
   - `main` (`583db9f`) is **6 commits ahead** of `origin/main` (`f72a5d4`), with **36 modified/deleted tracked files** (`+1,182 / -1,797` lines) and **9 untracked source/test files** (`src/main/crx-package.ts`, `src/main/crx-worker.ts`, `src/main/extension-frame-preload.ts`, `src/main/keeper-privacy-preload.ts`, `src/main/pane-theme.ts`, `src/main/shorts-playback.ts`, `src/main/youtube-shorts.ts`, `src/shared/youtube-shorts.ts`, `tests/extensions.test.cjs`).
   - Merged branch `extension-support` (`origin/extension-support`) is still present and should be pruned.

2. **[BLOCKER] 178 MB of unrelated files sitting in `output/` (not gitignored)**
   - `output/eventhorizon-logo/` (**92 MB** — unrelated HyperFrames logo project with its own `AGENTS.md`, `CLAUDE.md`, and `package.json`).
   - `output/imagegen/` (**51 MB** — cyberpunk 4K renders).
   - `output/wallpapers/` (**35 MB** — cyberpunk wallpapers).
   - Also untracked: `.impeccable/hook.cache.json`.
   - [`.gitignore`](../.gitignore) is missing `release/`, `.impeccable/`, and a strategy for `output/` (move the two legitimate benchmark JSONs to `benchmarks/` and ignore `output/`).

3. **[BLOCKER] Missing `LICENSE` file and OSS metadata**
   - [`package.json`](../package.json#L30-L31) sets `"license": "MIT"` and `"author": ""` with no `repository`, `homepage`, or `bugs`, and **no `LICENSE` file exists** at repo root.
   - Missing `SECURITY.md` (essential for a public browser), `CONTRIBUTING.md`, and CI workflow (`.github/workflows/ci.yml` running `npm ci`, `npm test`, `npm run lint`, `npx tsc --noEmit`, `npm run build`).

### High-Value Cleanup Before Going Public

4. **[HIGH] Dead legacy code tracked in `src/`**
   - `src/main/view-manager.ts` (336 lines — deprecated `BrowserView`, unvalidated `setWindowOpenHandler`, zero references).
   - `src/main/ipc.ts` (73 lines — zero references).
   - `src/shared/types.ts` (81 lines — only imported by the dead files above; conflicts with `src/shared/workspace.ts`).
   - ~25 unused legacy channel constants in [`src/shared/ipc-channels.ts`](../src/shared/ipc-channels.ts#L5-L48), dead `onMenuCommand` in [`src/main/window-manager.ts`](../src/main/window-manager.ts#L47-L54), deprecated unused `getSession()` in [`src/main/tile-view-manager.ts`](../src/main/tile-view-manager.ts#L104-L106), and dead `#tile-container webview` CSS in [`src/renderer/styles/main.css`](../src/renderer/styles/main.css#L215-L223).

5. **[HIGH] Stale prototype docs at repo root & sparse end-user README**
   - [`BUILD_PLAN.md`](archive/BUILD_PLAN.md) and [`overview.md`](archive/overview.md) are Jan 2026 prototype specs with unchecked checklists and outdated shortcuts/architecture (`BrowserView`, "Extensions: Non-goals", `Mod+Enter`). Remove or move to `docs/archive/`.
   - [`README.md`](../README.md) lacks a clear end-user overview, keybindings table, and binary installation instructions.

6. **[MEDIUM] Bespoke personal coupling & minor consistency**
   - Keeper Password Manager is hardcoded as a top-level menu item ([`src/main/menus.ts`](../src/main/menus.ts#L84-L87), [`src/main/crx-downloader.ts`](../src/main/crx-downloader.ts#L8)). For a public release, either document why Keeper is built in or generalize the CRX3 installer to accept a user-supplied Chrome Web Store ID.
   - [`src/shared/workspace.ts`](../src/shared/workspace.ts#L156-L159) still uses `Math.random()` for IDs while the rest of the codebase uses `crypto.randomUUID()`.

---

## 4. Multi-Machine Binary Packaging Readiness (Goal 2)

### Packaging Blockers

1. **[BLOCKER] Missing all binary icon assets referenced in `electron-builder.json`**
   - [`electron-builder.json`](../electron-builder.json#L25-L60) references `build/icon.ico`, `build/icon.icns`, and `build/icons/` (PNGs). **None exist** (`build/icons/` is empty; only [`build/icon.svg`](../build/icon.svg) exists). `electron-builder` packaging will fail or ship broken icons across Windows, macOS, and Linux.

2. **[BLOCKER] Uncleaned `dist/` leaks deleted modules into `app.asar`**
   - `dist/` currently contains stale deleted files (`dist/main/overlay-preload.js`, `dist/renderer/overlay.html`, `dist/renderer/overlay.js`, `dist/main/819.index.js`, `dist/main/src_main_crx-downloader_ts.index.js`, and legacy `*.d.ts` / `*.d.ts.map` files).
   - `package.json`'s `build` and `package:*` scripts do not clean `dist/` first, and `electron-builder.json` packs `"dist/**/*"`. Every deleted file would ship inside `app.asar`.
   - **Fix:** Clean `dist/` automatically before every `build` / `package` using a cross-platform Node command (`fs.rmSync`) rather than `rm -rf` so Windows builds work too.

3. **[BLOCKER] No single-instance lock (`app.requestSingleInstanceLock()`)**
   - **Where:** [`src/main/index.ts`](../src/main/index.ts).
   - **Issue:** Launching the installed Tilora binary twice spawns two independent Electron processes pointing at the same `userData` directory and Chromium `Partitions/`, causing race conditions on `tilora-windows.json`, `tilora-state-*.json`, `tilora-profiles.json`, and Chromium profile locks.
   - **Fix:** Call `app.requestSingleInstanceLock()` early in `src/main/index.ts`; quit the second instance and focus an existing window (or open a new window) in the `second-instance` handler.

### Platform & Multi-Machine Distribution Issues

4. **[HIGH] Linux sandbox across distributions (`deb` vs `AppImage`)**
   - [`scripts/setup-sandbox.cjs`](../scripts/setup-sandbox.cjs) only runs for dev checkouts (`prestart`/`predev`).
   - Packaged **`.deb`** sets `chrome-sandbox` to `root:root 4755` via postinst and works cleanly across Debian/Ubuntu machines (including Ubuntu 24.04+ AppArmor user-namespace restrictions).
   - Packaged **`AppImage`** cannot carry a setuid-root `chrome-sandbox` and will fail to launch on Ubuntu 24.04+ without an AppArmor profile (and `--no-sandbox` breaks both security and extension service-worker preloads).
   - **Recommendation:** Prefer native `.deb` (plus `.rpm` / `pacman` if targeting Fedora/Arch) for Linux machines; add `arm64` to Linux targets if targeting ARM64 Linux hosts; set Debian-compliant `maintainer: "Name <email>"` in [`electron-builder.json`](../electron-builder.json#L51) and update `copyright` from `2024` to `2026`.

5. **[HIGH] Packaged `app.asar` smoke test required for extension preloads**
   - [`electron-builder.json`](../electron-builder.json#L13) unpacks `dist/main/crx-worker.js` for `worker_threads` (matching [`src/main/crx-downloader.ts`](../src/main/crx-downloader.ts#L31-L32)).
   - However, `electron-chrome-extensions` resolves `chrome-extension-api.preload.js` inside `app.asar` and logs an error if `existsSync` fails, and service-worker preloads (`keeper-privacy-preload.js`) + frame preloads (`tile-preload.js`, `extension-frame-preload.js`) have not been verified inside a packaged `.asar`. Smoke-test Keeper install + popup + tile context menu inside a real packaged build before tagging.

6. **[HIGH] macOS Gatekeeper & Windows SmartScreen + CI matrix builds**
   - Unsigned macOS `arm64` DMGs are rejected by Gatekeeper ("damaged and can't be opened") unless signed/notarized (or manually cleared with `xattr -cr` on personal machines).
   - Rather than cross-compiling locally, add a GitHub Actions release workflow (`.github/workflows/release.yml`) building natively on `ubuntu-latest`, `macos-latest`, and `windows-latest` runners on version tags (`v*`) with SHA256 checksums attached to GitHub Releases.

---

## Recommended Pre-Release Action Plan

1. **Repo cleanup (Goal 1):**
   - Move/delete the 178 MB of unrelated assets in `output/` (`eventhorizon-logo/`, `imagegen/`, `wallpapers/`) and `.impeccable/`.
   - Move the two benchmark JSONs to `benchmarks/`; add `release/`, `output/`, and `.impeccable/` to `.gitignore`.
   - Delete dead legacy code (`src/main/view-manager.ts`, `src/main/ipc.ts`, `src/shared/types.ts`, unused `ipc-channels.ts` entries, `save-app-state` IPC) and archive/remove `BUILD_PLAN.md` and `overview.md`.
   - Review and commit the clean working tree in logical commits; prune the old `extension-support` branch.
   - Add `LICENSE` (MIT), `SECURITY.md`, `package.json` metadata (`author`, `repository`, `homepage`, `bugs`), and an end-user-focused `README.md`.

2. **Security & correctness hardening (Goals 1 & 2):**
   - Add `app.requestSingleInstanceLock()` + `second-instance` handler in `src/main/index.ts`.
   - Harden `ProfileManager` (atomic `0o600` writes, IPC validation for `name`/`color`, session cleanup on delete).
   - Enforce actual decompressed byte limit + `0o600`/`0o700` permissions in `crx-package.ts` / `crx-downloader.ts`.
   - Address `electron-chrome-extensions` `crx-msg` / `crx-msg-remote` sender verification (or disable `crx-msg-remote` and document extension isolation).
   - Configure `@electron/fuses` in `afterPack`.

3. **Performance polish (Goal 2):**
   - Stop rebuilding the OS menu bar on `state.loading` transitions in `src/main/menus.ts`.
   - Replace the unconditional 1 Hz `fs.watchFile` poll in `src/main/pane-theme.ts`.
   - Make YouTube H.264 preference configurable rather than unconditionally capping modern GPUs to 1080p.

4. **Packaging & distribution (Goal 2):**
   - Generate `build/icon.ico`, `build/icon.icns`, and `build/icons/{16,32,48,64,128,256,512}x*.png` from `build/icon.svg`.
   - Clean `dist/` automatically before every `build` / `package` (using cross-platform Node `fs.rmSync`).
   - Update `electron-builder.json` (`copyright`, `maintainer` email, Linux `arm64` if needed, `executableName: "tilora"`).
   - Smoke-test a packaged `.deb` (and `.dmg`/`.exe` if targeting macOS/Windows) including tile isolation, session restore, second-instance launch, and extension install/reload.
   - Add `.github/workflows/ci.yml` and `.github/workflows/release.yml` to build checksummed binaries per tag.
