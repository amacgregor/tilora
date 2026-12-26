# Tilora

Tilora is an experimental desktop browser. Split a window into independent
web pages, arrange them with the keyboard and save groups of pages as
workspaces. Each window uses one browser profile.

## Install a local build

Build on the target operating system using Node.js 22.18 or later. Run
`npm ci`, then `npm run package` and `node scripts/verify-package.cjs`.
The installers and SHA256SUMS appear in `release/`.

| Platform | Local installation |
| --- | --- |
| Debian / Ubuntu x64 | From the checkout, run `cd release`, verify with `sha256sum -c SHA256SUMS`, then install the current build with `sudo apt install ./tilora_0.1.0_amd64.deb`. Launch Tilora from the applications menu. |
| macOS Intel and Apple Silicon | Open the matching signed and notarized DMG and drag Tilora to Applications. |
| Windows x64 | Run the signed NSIS installer or use the portable executable. |

Windows and macOS builds still need native verification. See the
[release checks](docs/release.md) before distributing a build. Tilora ships
without automatic updates. Linux builds target Debian packages because some
AppImage launchers silently disable Chromium sandboxing.

## Sessions and workspaces

Switching workspaces releases the current pages and reloads saved URLs when
you return. Save forms first. Live page state and scroll positions may be
lost. Closing a window keeps it in the restore list. On launch, Cancel exits
without discarding the session. Discard deletes saved windows and workspaces.
Deleting a closed, non-default profile queues its site data, extensions and
saved windows for cleanup on the next launch. A missing profile leaves its
windows unopened. Tilora allows sites to autoplay audio and video.

## Development

```sh
npm ci
npm start
```

`npm start` builds the app and opens Electron. Use `npm run dev` to run with
Webpack watching for changes; closing Electron also stops the watchers.

### Terminal shortcuts

Run `./tilora` from the checkout to build and start the app, or `./tilora dev`
to start it with file watchers. To use both commands from any directory on Linux
or macOS, run this once from the checkout with `~/.local/bin` on your PATH.

```sh
mkdir -p "$HOME/.local/bin"
ln -s "$PWD/tilora" "$HOME/.local/bin/tilora"
```

Then use `tilora` or `tilora dev`.

### Pane highlight

In a split workspace, a one-pixel outline marks the selected pane while its window is active.
Single-pane workspaces have no focus outline.

Tilora uses the system accent by default. On Linux it also reads `[colors]` → `accent`
from `$XDG_CONFIG_HOME/theme/colors.ini` (normally `~/.config/theme/colors.ini`).
Theme managers can write that file or start Tilora with `TILORA_THEME_FILE` pointing to another
INI file. Existing files and explicitly configured paths are polled once a second. Restart after creating a previously absent default file.

```ini
[colors]
accent = #c8ab7c
```

To override just the pane outline, set `pane-focus = #RRGGBB` in the same section.
Use `pane-focus = none` to hide it.

### Tile audio

The speaker beside the address bar mutes or unmutes the selected tile. Sound waves
indicate audible playback, and a crossed speaker indicates mute. Alt+M toggles the same setting.

### Tile context menu

Right-click a tile to mute it, listen to it alone, split it, or close it.
Links, selections, text fields, images, and media have their own actions.
Shift+F10 opens the menu from the keyboard. Inside an embedded player it opens
the tile actions directly. Shift+right-click lets a site handle its own menu.

### Extensions

Keeper is the only store extension with a pinned identity and a dedicated
compatibility preload. Use separate profiles for Keeper and unpacked
extensions. Existing mixed installations load only the first extension type
listed for that profile. Use a disposable vault for testing.

In the profile where you want Keeper, choose **Extensions → Install Keeper Password Manager…**.
Tilora downloads the Chrome Web Store package and verifies its signature and extension ID.
Reload any open sign-in page, then choose **Extensions → Open Keeper** to sign in.
Choose **Check for Keeper Update…** in the same menu to update it manually.

Each profile has its own installed extensions and vault session. For other Chrome extensions,
choose **Load Unpacked Extension…** and select a trusted folder containing `manifest.json`.
Keep that folder in place across restarts. Compatibility depends on the Chrome APIs the
extension uses. Use **Extensions → Remove** to uninstall an extension from the current profile.

### Rename a workspace

Open the workspace dropdown and choose **Rename Workspace…**. Type the new name
in the toolbar and press Enter to save or Escape to cancel.

### Player fullscreen

When a tile is zoomed or is the only tile in the workspace, the player's fullscreen
button hides Tilora's toolbar. The video fills the existing window.
Escape restores the toolbar and keeps a zoomed tile zoomed. When several tiles
are visible, player fullscreen stays inside its tile and the toolbar stays visible.

### Tile shortcuts

| Shortcut | Action |
| --- | --- |
| Ctrl+Shift+Enter | Zoom the focused tile to fill the space below the toolbar. Press again to restore the split. |
| Ctrl+W | Close the focused tile. The last tile stays open. |
| Ctrl+Shift+T | Reopen the most recently closed tile in this workspace, including its URL, mute setting and split position when available. |
| Ctrl+Shift+W | Close the window. |

On macOS, use Command in place of Ctrl. Tilora remembers the last 20 tile closures
per window until the window closes.

### YouTube Shorts auto-scroll

In **Navigate**, enable **Auto-scroll YouTube Shorts** to advance when a Short finishes.
The same checkbox appears when you right-click a desktop YouTube Shorts tile. It starts
off and Tilora remembers your choice for each profile. Turn it off to resume looping.

### YouTube playback

Tilora uses native codec selection by default. On older hardware, try
**Navigate → Prefer H.264 on YouTube** and reload the page. This session-wide
choice can limit available resolutions. YouTube Music is unaffected.
Use `TILORA_YOUTUBE_H264=1 ./tilora` to start with the preference enabled.

### Playback diagnostics

Launch a fresh development session to sample media playback.

```sh
TILORA_MEDIA_DIAGNOSTICS=1 ./tilora dev
```

Terminal lines marked `[tilora-media]` contain JSON. Decoder changes report the
tile ID, Chromium player ID, codecs, decoder name and platform decoder flag.
Every three seconds, samples report the renderer PID and CPU percentage, media
dimensions, playback position, readiness, waits, media error codes and frame
counts. For a dropped-frame percentage, divide the sum of `dropped` by the sum
of `frames` over the same intervals. A null frame count marks an audio element
or an interval without a comparable starting counter.

Element IDs are local to the tile's top-level document. Embedded players can
lack element samples, and tiles that share a renderer also share its CPU reading.
A waiting event can accompany startup or a seek. Diagnostic records omit page
addresses and titles. Sampling ends when the tile closes or its debugger detaches.

### Workspace lifecycle benchmark (Linux)

Run this from the checkout on a graphical desktop. Pass a local 1080p H.264 MP4
with an audio track and at least five seconds of footage.

```sh
npm run build
node scripts/benchmark-workspaces.cjs /path/to/clip.mp4
```

The benchmark opens a temporary profile and serves the fixture on loopback.
It plays and pauses three videos, switches to a single empty fixture page,
restores the four-tile workspace, and closes the three playing tiles. The final
`REPORT` line includes renderer exit counts, summed RSS, partial PSS coverage,
and timings for the focused tile and all four pages. Use `--cycles=8` for a
longer memory run or `--timings-only` for twelve restore measurements.

### Linux sandbox

On Linux, Electron needs an OS-supported sandbox. Use an enabled user namespace
or an administrator-installed sandbox helper from a trusted distribution. On startup,
the development scripts can link to an existing root-owned Chromium helper.
Run `npm run setup:sandbox` to check the helper separately.
