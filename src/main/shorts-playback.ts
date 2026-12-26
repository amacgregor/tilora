import { isShortsPath } from '@shared/youtube-shorts';

// Register only while the profile preference is enabled in a top-level YouTube document.
export function enableShortsAutoScroll(): () => void {
  const listeners = new AbortController();
  const capture = { capture: true, signal: listeners.signal };
  let player: HTMLVideoElement | null = null;
  let route = '';
  let restoreLoop = false;
  let advanced = false;

  function nextAction(): (() => void) | null {
    const feed = player?.closest('ytd-shorts');
    const button = feed?.querySelector<HTMLButtonElement>('#navigation-button-down:not([hidden]) button:not(:disabled):not([aria-disabled="true"])');
    if (button?.getClientRects().length) return () => button.click();

    // Narrow tiles hide the arrows and use a vertically snapping feed.
    const scroller = feed?.querySelector<HTMLElement>('#shorts-container');
    if (!scroller || !scroller.clientHeight || scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 1) return null;
    return () => scroller.scrollBy({ top: scroller.clientHeight, behavior: 'instant' });
  }

  function disableLoop(): void {
    if (!player?.loop) return;
    if (!nextAction()) {
      // The feed can finish loading its navigation after playback starts.
      player.addEventListener('timeupdate', disableLoop);
      return;
    }
    player.removeEventListener('timeupdate', disableLoop);
    restoreLoop = true;
    player.loop = false;
  }
  const loopObserver = new MutationObserver(disableLoop);

  function release(): void {
    loopObserver.disconnect();
    player?.removeEventListener('timeupdate', disableLoop);
    if (player && restoreLoop) player.loop = true;
    player = null;
    restoreLoop = false;
    advanced = false;
  }

  function sync(): void {
    const path = location.pathname;
    const watching = !document.hidden && isShortsPath(path);
    const current = watching
      ? document.querySelector<HTMLVideoElement>('ytd-shorts:not([hidden]) #shorts-player:not(.ad-showing) video.html5-main-video')
      : null;
    if (current !== player || route !== path) {
      release();
      route = path;
      player = current;
      if (player) loopObserver.observe(player, { attributes: true, attributeFilter: ['loop'] });
    }
    // YouTube can attach an already-playing video after both the navigation
    // and media start events. Stop listening as soon as we find that player.
    if (watching && !current) document.addEventListener('timeupdate', sync, capture);
    else document.removeEventListener('timeupdate', sync, true);
    disableLoop();
  }

  function ended(event: Event): void {
    if (!event.isTrusted || !player || event.target !== player || !player.ended || advanced ||
        document.hidden || route !== location.pathname || !player.closest('ytd-shorts:not([hidden]) #shorts-player:not(.ad-showing)')) return;
    const next = nextAction();
    if (next) {
      advanced = true;
      next();
    }
  }

  document.addEventListener('playing', sync, capture);
  document.addEventListener('loadedmetadata', sync, capture);
  document.addEventListener('yt-navigate-finish', sync, capture);
  document.addEventListener('visibilitychange', sync, capture);
  window.addEventListener('popstate', sync, capture);
  window.addEventListener('pageshow', sync, capture);
  window.addEventListener('pagehide', release, capture);
  document.addEventListener('ended', ended, capture);
  sync();
  return () => { listeners.abort(); release(); };
}
