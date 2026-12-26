import type { WebContents } from 'electron';
import { IPC_CHANNELS } from '@shared/ipc-channels';
import { isYouTubeDesktop } from '@shared/youtube-shorts';
import { profileManager } from './profile-manager';

export function sendShortsPreference(contents: WebContents, profileId: string): void {
  if (contents.isDestroyed()) return;
  const url = URL.parse(contents.getURL());
  // YouTube can enter Shorts without loading another document.
  if (url && isYouTubeDesktop(url.origin)) {
    contents.send(IPC_CHANNELS.YOUTUBE_SHORTS_AUTO_SCROLL, profileManager.getProfile(profileId)?.shortsAutoScroll === true);
  }
}
