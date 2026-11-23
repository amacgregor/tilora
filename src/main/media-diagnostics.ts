import { app, type WebContents } from 'electron';

// This runs in an isolated world in the tile's top-level document. Element
// identity and counters reset with the document, and removed elements can be GC'd.
const sampleMedia = `(() => {
  const state = globalThis.tiloraPlayback ??= { elements: new WeakMap(), next: 0 };
  const samples = [];
  for (const el of document.querySelectorAll('video, audio')) {
    let prev = state.elements.get(el);
    if (!prev) {
      prev = { element: ++state.next, frames: null, drops: null, waits: 0 };
      state.elements.set(el, prev);
      el.addEventListener('waiting', () => prev.waits++);
      el.addEventListener('emptied', () => { prev.frames = prev.drops = null; prev.waits = 0; });
    }
    const q = el.getVideoPlaybackQuality?.();
    const frames = q?.totalVideoFrames ?? null;
    const drops = q?.droppedVideoFrames ?? null;
    const comparable = frames !== null && prev.frames !== null && frames >= prev.frames && drops >= prev.drops;
    samples.push({
      element: prev.element, kind: el.localName, width: el.videoWidth ?? 0, height: el.videoHeight ?? 0,
      paused: el.paused, readyState: el.readyState, visible: document.visibilityState === 'visible',
      timeSeconds: el.currentTime, frames: comparable ? frames - prev.frames : null,
      dropped: comparable ? drops - prev.drops : null, waits: prev.waits, mediaError: el.error?.code ?? null
    });
    prev.frames = frames; prev.drops = drops; prev.waits = 0;
  }
  return samples;
})()`;

function record(data: Record<string, unknown>): void {
  console.info('[tilora-media] ' + JSON.stringify({ at: Date.now(), ...data }));
}

function codecNames(raw: string): string[] {
  try {
    const tracks: unknown = JSON.parse(raw);
    if (!Array.isArray(tracks)) return [];
    return tracks.flatMap((track: unknown) => {
      if (!track || typeof track !== 'object' || !('codec' in track)) return [];
      return typeof track.codec === 'string' && /^[\w.-]{1,48}$/.test(track.codec) ? [track.codec] : [];
    });
  } catch { return []; }
}

type Poll = (cpu: ReadonlyMap<number, number>) => void;
const polls = new Set<Poll>();
let timer: NodeJS.Timeout | undefined;

export function observeTileMedia(tile: string, contents: WebContents): void {
  if (process.env.TILORA_MEDIA_DIAGNOSTICS !== '1' || app.isPackaged) return;
  const client = contents.debugger;
  if (client.isAttached() || contents.isDevToolsOpened()) {
    record({ tile, status: 'debugger-busy' });
    return;
  }
  try { client.attach(); } catch {
    record({ tile, status: 'attach-failed' });
    return;
  }

  let hasPlayer = false;
  let pending = false;
  let closed = false;
  let documentNumber = 0;
  function onNavigation(): void { documentNumber++; hasPlayer = false; }
  contents.on('did-navigate', onNavigation);
  const poll: Poll = cpu => {
    if (!hasPlayer || pending || closed || contents.isDestroyed()) return;
    const document = documentNumber;
    const pid = contents.getOSProcessId();
    pending = true;
    void contents.executeJavaScriptInIsolatedWorld(1002, [{ code: sampleMedia }])
      .then((elements: unknown) => {
        if (!closed && document === documentNumber && Array.isArray(elements) && elements.length) {
          record({ tile, document, pid, rendererCpuPercent: cpu.get(pid), elements });
        }
      })
      .catch(() => { /* The renderer may have navigated or closed during the sample. */ })
      .finally(() => { pending = false; });
  };

  interface MediaMessage {
    playerId?: string;
    properties?: { name: string; value: string }[];
    errors?: unknown[];
  }
  function onMessage(_event: Electron.Event, method: string, data: MediaMessage): void {
    if (!method.startsWith('Media.')) return;
    hasPlayer = true;
    const player = data.playerId;
    if (method === 'Media.playerErrorsRaised') {
      record({ tile, document: documentNumber, player, playerErrors: data.errors?.length ?? 0 });
    }
    if (method !== 'Media.playerPropertiesChanged') return;
    const properties: Record<string, unknown> = {};
    for (const { name, value } of data.properties ?? []) {
      if (name === 'kVideoTracks' || name === 'kAudioTracks') properties[name] = codecNames(value);
      if ((name === 'kVideoDecoderName' || name === 'kAudioDecoderName') && /^[\w.-]{1,64}$/.test(value)) properties[name] = value;
      if (name === 'kIsPlatformVideoDecoder' && (value === 'true' || value === 'false')) properties[name] = value === 'true';
    }
    if (Object.keys(properties).length) record({ tile, document: documentNumber, player, properties });
  }
  function cleanup(): void {
    if (closed) return;
    closed = true;
    polls.delete(poll);
    if (!polls.size && timer) { clearInterval(timer); timer = undefined; }
    client.off('message', onMessage);
    client.off('detach', cleanup);
    contents.off('did-navigate', onNavigation);
    contents.off('destroyed', cleanup);
  }
  client.on('message', onMessage);
  client.once('detach', cleanup);
  contents.once('destroyed', cleanup);
  polls.add(poll);
  timer ??= setInterval(() => {
    const cpu = new Map(app.getAppMetrics().map(p => [p.pid, p.cpu.percentCPUUsage]));
    for (const sample of polls) sample(cpu);
  }, 3000).unref();
  void client.sendCommand('Media.enable').catch(() => {
    if (closed) return;
    record({ tile, status: 'media-unavailable' });
    cleanup();
    if (!contents.isDestroyed() && client.isAttached()) client.detach();
  });
}
