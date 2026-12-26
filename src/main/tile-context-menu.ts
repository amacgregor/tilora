import { extensionManager } from './extension-manager';
import { clipboard, Menu, type BrowserWindow, type ContextMenuParams, type MenuItemConstructorOptions, type WebContentsView } from 'electron';
import { IPC_CHANNELS } from '@shared/ipc-channels';
import type { TileMenuState } from '@shared/workspace';
import type { TileContextAction } from '@shared/tile-ipc';
import { allowedTileUrl, tileViewManager } from './tile-view-manager';

export function showTileContextMenu(window: BrowserWindow, view: WebContentsView, viewId: string,
  params: ContextMenuParams | undefined, state: TileMenuState, shorts?: MenuItemConstructorOptions): void {
  const contents = view.webContents;
  const frame = params ? params.frame : contents.focusedFrame;
  if (!frame || frame.isDestroyed()) return;

  const items: MenuItemConstructorOptions[] = [];
  let valid = true;
  const add = (label: string, action: () => void, enabled = true): void => {
    items.push({ label, enabled, click: () => {
      if (valid && !contents.isDestroyed() && !window.isDestroyed() && !frame.isDestroyed() && !frame.detached) action();
    } });
  };
  const separate = (): void => {
    if (items.length && items.at(-1)?.type !== 'separator') items.push({ type: 'separator' });
  };
  const send = (command: TileContextAction): void => {
    window.webContents.send(IPC_CHANNELS.TILE_CONTEXT_COMMAND, { ...command, viewId });
  };

  if (params) {
    if (params.linkURL) {
      const url = params.linkURL;
      if (allowedTileUrl(url)) add('Open Link in New Tile', () => send({ action: 'open-link', url }));
      add('Copy Link Address', () => { void clipboard.writeText(url); });
      separate();
    }
    if (params.mediaType === 'audio' || params.mediaType === 'video') {
      const kind = params.mediaType === 'audio' ? 'Audio' : 'Video';
      if (frame === contents.mainFrame) {
        const play = params.mediaFlags.isPaused;
        add((play ? 'Play ' : 'Pause ') + kind, () => frame.send(IPC_CHANNELS.TILE_MEDIA_PLAYBACK, play), !params.mediaFlags.inError);
      }
      if (params.mediaType === 'video' && !params.mediaFlags.inError) {
        add('Copy Video Frame', () => frame.copyVideoFrameAt(params.x, params.y));
      }
      if (allowedTileUrl(params.srcURL)) add('Copy ' + kind + ' Address', () => { void clipboard.writeText(params.srcURL); });
      separate();
    }
    if (params.mediaType === 'image') {
      if (params.hasImageContents) add('Copy Image', () => contents.copyImageAt(params.x, params.y));
      if (params.srcURL) add('Copy Image Address', () => { void clipboard.writeText(params.srcURL); });
      separate();
    }
    const flags = params.editFlags;
    if (params.isEditable) {
      add('Undo', () => contents.undo(), flags.canUndo);
      add('Redo', () => contents.redo(), flags.canRedo);
      separate();
      add('Cut', () => contents.cut(), flags.canCut);
      add('Copy', () => contents.copy(), flags.canCopy);
      add('Paste', () => contents.paste(), flags.canPaste);
      add('Select All', () => contents.selectAll(), flags.canSelectAll);
      separate();
    } else if (params.selectionText && flags.canCopy) {
      add('Copy', () => contents.copy());
      separate();
    }
  }

  if (shorts) { items.push(shorts); separate(); }
  const muted = contents.isAudioMuted();
  add(muted ? 'Unmute This Tile' : 'Mute This Tile', () => { tileViewManager.setMuted(viewId, !muted); });
  add('Unmute Only This Tile', () => send({ action: 'solo' }));
  separate();
  add('Split Side by Side', () => send({ action: 'split-vertical' }));
  add('Split Top and Bottom', () => send({ action: 'split-horizontal' }));
  add(state.zoomed ? 'Restore Split' : 'Zoom Tile', () => send({ action: 'zoom' }), state.multipleTiles);
  add('Close Tile', () => send({ action: 'close' }), state.multipleTiles);
  add('Reopen Closed Tile', () => send({ action: 'reopen' }), state.canReopen);

  // A menu belongs to the document and native view where it was opened.
  const extensions = params ? extensionManager.contextItems(contents, params) : [];
  if (extensions.length) separate();
  const menu = Menu.buildFromTemplate([...items, ...extensions]);
  const dismiss = (): void => {
    valid = false;
    if (!window.isDestroyed()) menu.closePopup(window);
  };
  const navigating = (event: Electron.Event<Electron.WebContentsDidStartNavigationEventParams>): void => {
    if (event.isMainFrame || event.frame === frame) dismiss();
  };
  contents.on('did-start-navigation', navigating);
  contents.once('destroyed', dismiss);
  const bounds = view.getBounds();
  menu.popup({ window, frame, x: bounds.x + (params?.x ?? 12), y: bounds.y + (params?.y ?? 12), sourceType: params?.menuSourceType,
    callback: () => {
      contents.removeListener('did-start-navigation', navigating);
      contents.removeListener('destroyed', dismiss);
    },
  });
}
