import { ipcRenderer } from 'electron';
import { IPC_CHANNELS } from '@shared/ipc-channels';

if (process.isMainFrame) {
  document.addEventListener('click', event => {
    if (event.isTrusted && event.target instanceof Element && event.target.id === '__tilora_audio_indicator') {
      ipcRenderer.send(IPC_CHANNELS.TILE_VIEW_INDICATOR_CLICK);
    }
  }, true);
}
