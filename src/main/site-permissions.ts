import { type BrowserWindow, dialog, type Session, type WebContents } from 'electron';
import { join } from 'node:path';

const configured = new WeakSet<Session>();
// Session registrations affect new documents. A reload applies the toggle.
let preferH264 = process.env.TILORA_YOUTUBE_H264 === '1';
const preloadDirectories = new Map<Session, string>();
export function prefersH264(): boolean { return preferH264; }

function registerCodec(session: Session, directory: string): void {
  session.registerPreloadScript({ id: 'tilora-h264', type: 'frame', excludeGlobs: ['chrome-extension://*/*'],
    filePath: join(directory, 'youtube-h264-preload.js') });
}

export function setH264(enabled: boolean): void {
  if (preferH264 === enabled) return;
  for (const [session, directory] of preloadDirectories) {
    if (enabled) registerCodec(session, directory);
    else session.unregisterPreloadScript('tilora-h264');
  }
  preferH264 = enabled;
}

const supported = new Set(['notifications', 'geolocation', 'media', 'fullscreen', 'pointerLock', 'clipboard-read']);

function permissionOrigin(url: string, permission: string): string | undefined {
  const parsed = URL.parse(url);
  if (parsed?.protocol === 'https:' || (parsed?.protocol === 'http:' && permission === 'fullscreen')) {
    return parsed.origin;
  }
  return undefined;
}

// Decisions live only in the profile session and expire on application exit.
export function configureSitePermissions(
  session: Session, owner: (contents: WebContents) => BrowserWindow | null, preloadDirectory: string,
): void {
  if (configured.has(session)) return;
  configured.add(session);
  session.registerPreloadScript({ type: 'frame', excludeGlobs: ['chrome-extension://*/*'], filePath: join(preloadDirectory, 'tile-preload.js') });
  preloadDirectories.set(session, preloadDirectory);
  if (preferH264) registerCodec(session, preloadDirectory);
  const decisions = new Map<string, boolean>();
  const pending = new WeakSet<WebContents>();

  session.setPermissionCheckHandler((contents, permission, url, details) => {
    const origin = permissionOrigin(url, permission);
    if (!origin || !contents || contents.isDestroyed() || !details.isMainFrame ||
        !contents.isFocused() || !owner(contents)?.isFocused() ||
        origin !== permissionOrigin(contents.getURL(), permission)) return false;
    const capability = permission === 'media' ? 'media-' + details.mediaType : permission;
    return decisions.get(origin + '/' + capability) === true;
  });

  session.setPermissionRequestHandler((contents, permission, respond, details) => {
    const origin = permissionOrigin(details.requestingUrl, permission);
    if (!contents || contents.isDestroyed() || !details.isMainFrame || !origin ||
        origin !== permissionOrigin(contents.getURL(), permission) || !supported.has(permission)) return respond(false);
    const media = 'mediaTypes' in details ? details.mediaTypes ?? [] : [];
    if (permission === 'media' && (!media.length || !media.every(type => type === 'audio' || type === 'video'))) return respond(false);
    const capabilities = permission === 'media' ? media.map(type => 'media-' + type) : [permission];
    const keys = capabilities.map(capability => origin + '/' + capability);
    if (keys.some(key => decisions.get(key) === false)) return respond(false);

    const window = owner(contents);
    if (!window || !window.isFocused() || !contents.isFocused()) return respond(false);
    if (keys.every(key => decisions.get(key) === true)) return respond(true);
    if (pending.has(contents)) return respond(false);
    pending.add(contents);
    void dialog.showMessageBox(window, {
      type: 'question', buttons: ['Deny', 'Allow'], defaultId: 0, cancelId: 0,
      title: 'Site permission', message: origin + ' requests ' + capabilities.join(', '),
      detail: 'Remember this decision for this profile until Tilora closes.',
    }).then(({ response }) => {
      if (contents.isDestroyed() || !contents.isFocused() || !window.isFocused() || permissionOrigin(contents.getURL(), permission) !== origin) return respond(false);
      keys.forEach(key => decisions.set(key, response === 1));
      respond(response === 1);
    }, () => respond(false)).finally(() => pending.delete(contents));
  });
}
