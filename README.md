# Tilora

A tiled workspace browser with BSP layouts. Development requires Node.js 22.18 or later.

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

### Tile context menu

Right-click a tile to mute it, listen to it alone, split it, or close it.
Links, selections, text fields, images, and media have their own actions.
Shift+F10 opens the menu from the keyboard. Inside an embedded player it opens
the tile actions directly. Shift+right-click lets a site handle its own menu.

### Updated close shortcuts

Ctrl+W now closes the focused tile. Ctrl+Shift+W closes its window. On macOS,
use Command in place of Ctrl. The last tile stays open until you close the window.

### YouTube playback

Tilora prefers H.264 by default on top-level YouTube video pages when the browser
supports it. YouTube Music uses its own codec selection. If a video or resolution
is unavailable in H.264, launch with the preference disabled for that session.

```sh
TILORA_YOUTUBE_H264=0 ./tilora dev
```

The same setting works with `./tilora`.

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
