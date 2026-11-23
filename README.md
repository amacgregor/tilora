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

### Prefer H.264 on YouTube

```sh
TILORA_YOUTUBE_H264=1 ./tilora dev
```

This launch option lets YouTube select H.264 on machines with an H.264 hardware
decoder. It applies to top-level YouTube video pages and preserves YouTube Music's
codec choices. Quality options depend on the H.264 renditions available for each
video. If a video or resolution is unavailable, relaunch with `./tilora dev`
to restore YouTube's usual selection. The same option works with `./tilora`.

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

### Linux sandbox

On Linux, Electron needs an OS-supported sandbox. Use an enabled user namespace
or an administrator-installed sandbox helper from a trusted distribution. On startup,
the development scripts can link to an existing root-owned Chromium helper.
Run `npm run setup:sandbox` to check the helper separately.
