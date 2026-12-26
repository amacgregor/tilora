import { enableShortsAutoScroll } from './shorts-playback';
import { isYouTubeDesktop } from '@shared/youtube-shorts';
import { ipcRenderer } from 'electron';
import { IPC_CHANNELS } from '@shared/ipc-channels';

// Let Chromium build its native hit-test data, even on players that supply a
// custom menu. Shift + right-click explicitly hands the event to the site.
let menuMedia: WeakRef<HTMLMediaElement> | undefined;
window.addEventListener('contextmenu', event => {
  if (!event.isTrusted) return;
  const media = event.composedPath().find(node => node instanceof HTMLMediaElement);
  menuMedia = media instanceof HTMLMediaElement ? new WeakRef(media) : undefined;
  if (!(event.button === 2 && event.shiftKey)) event.stopImmediatePropagation();
}, true);
window.addEventListener('keydown', event => {
  if (event.isTrusted && event.shiftKey && event.key === 'F10' && !event.ctrlKey && !event.altKey && !event.metaKey) {
    event.stopImmediatePropagation();
  }
}, true);

ipcRenderer.on(IPC_CHANNELS.TILE_MEDIA_PLAYBACK, (_event, play: boolean) => {
  const media = menuMedia?.deref();
  if (!media?.isConnected) return;
  if (play) void media.play().catch(() => {});
  else media.pause();
});

if (process.isMainFrame && isYouTubeDesktop(location.origin)) {
  let disable: (() => void) | undefined;
  ipcRenderer.on(IPC_CHANNELS.YOUTUBE_SHORTS_AUTO_SCROLL, (_event, enabled: boolean) => {
    if (enabled && !disable) disable = enableShortsAutoScroll();
    else if (!enabled && disable) { disable(); disable = undefined; }
  });
}
