import { type BrowserWindow, dialog, type Session, type WebContents } from 'electron';
import { join } from 'node:path';

const configured = new WeakSet<Session>();
const supported = new Set(['notifications', 'geolocation', 'media', 'fullscreen', 'pointerLock', 'clipboard-read']);

function secureOrigin(url: string): string | undefined {
  const parsed = URL.parse(url);
  return parsed?.protocol === 'https:' ? parsed.origin : undefined;
}

// Decisions live only in the profile session and expire on application exit.
export function configureSitePermissions(
  session: Session, owner: (contents: WebContents) => BrowserWindow | null, preloadDirectory: string,
): void {
  if (configured.has(session)) return;
  configured.add(session);
  if (process.platform === 'linux') {
    session.registerPreloadScript({
      type: 'frame', filePath: join(preloadDirectory, 'tile-preload.js'),
    });
  }
  if (process.env.TILORA_YOUTUBE_H264 !== '0') {
    session.registerPreloadScript({ type: 'frame', filePath: join(preloadDirectory, 'youtube-h264-preload.js') });
  }
  const decisions = new Map<string, boolean>();
  const pending = new WeakSet<WebContents>();

  session.setPermissionCheckHandler((contents, permission, url, details) => {
    const origin = secureOrigin(url);
    if (!origin || !contents || contents.isDestroyed() || !details.isMainFrame ||
        origin !== secureOrigin(contents.getURL())) return false;
    const capability = permission === 'media' ? 'media-' + details.mediaType : permission;
    return decisions.get(origin + '/' + capability) === true;
  });

  session.setPermissionRequestHandler((contents, permission, respond, details) => {
    const origin = secureOrigin(details.requestingUrl);
    if (!contents || contents.isDestroyed() || !details.isMainFrame || !origin ||
        origin !== secureOrigin(contents.getURL()) || !supported.has(permission)) return respond(false);
    const media = 'mediaTypes' in details ? details.mediaTypes ?? [] : [];
    if (permission === 'media' && (!media.length || !media.every(type => type === 'audio' || type === 'video'))) return respond(false);
    const capabilities = permission === 'media' ? media.map(type => 'media-' + type) : [permission];
    const keys = capabilities.map(capability => origin + '/' + capability);
    if (keys.some(key => decisions.get(key) === false)) return respond(false);
    if (keys.every(key => decisions.get(key) === true)) return respond(true);
    const window = owner(contents);
    if (!window || !window.isFocused() || !contents.isFocused() || pending.has(contents)) return respond(false);
    pending.add(contents);
    void dialog.showMessageBox(window, {
      type: 'question', buttons: ['Deny', 'Allow'], defaultId: 0, cancelId: 0,
      title: 'Site permission', message: origin + ' requests ' + capabilities.join(', '),
      detail: 'Remember this decision for this profile until Tilora closes.',
    }).then(({ response }) => {
      if (contents.isDestroyed() || secureOrigin(contents.getURL()) !== origin) return respond(false);
      keys.forEach(key => decisions.set(key, response === 1));
      respond(response === 1);
    }, () => respond(false)).finally(() => pending.delete(contents));
  });
}
