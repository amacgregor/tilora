import { extensionManager } from './extension-manager';
import { handleUI } from './trusted-ui';
/**
 * IPC Bridge for Tile View operations
 *
 * Registers IPC handlers that connect renderer requests to TileViewManager
 */

import { BrowserWindow } from 'electron';
import { WINDOW_CONFIG } from '@shared/constants';
import { IPC_CHANNELS } from '@shared/ipc-channels';
import { tileViewManager } from './tile-view-manager';
import type {
  CreateTileRequest,
  CreateTileResponse,
  BoundsUpdate,
  NavigateRequest,
  MuteRequest,
  SnapshotResponse,
} from '@shared/tile-ipc';

/**
 * Get window ID from the sender
 */
function getWindowId(event: Electron.IpcMainInvokeEvent): string | null {
  const browserWindow = BrowserWindow.fromWebContents(event.sender);
  if (!browserWindow) return null;

  // The window ID is stored on the BrowserWindow by WindowManager
  // We need to access it through a custom property
  return (browserWindow as BrowserWindow & { tiloraWindowId?: string }).tiloraWindowId || null;
}

function owns(event: Electron.IpcMainInvokeEvent, id: string): boolean {
  return tileViewManager.ownsView(getWindowId(event), id);
}

// Native rectangles use signed 32-bit coordinates; Y includes the toolbar offset.
const maxCoordinate = 2 ** 31 - 1 - WINDOW_CONFIG.toolbarHeight;

export function registerTileIpcHandlers(): void {
  // Create tile
  handleUI(
    IPC_CHANNELS.TILE_VIEW_CREATE,
    async (event, request: CreateTileRequest): Promise<CreateTileResponse> => {
      try {
        const windowId = getWindowId(event);
        if (!windowId) {
          return { tileId: '', success: false, error: 'Window not found' };
        }

        await extensionManager.prepare(windowId);
        const tileId = tileViewManager.createView(windowId, request.url);
        return { tileId, success: true };
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Unknown error';
        return { tileId: '', success: false, error: message };
      }
    }
  );

  // Destroy tile
  handleUI(
    IPC_CHANNELS.TILE_VIEW_DESTROY,
    (event, tileId: string): boolean => {
      return owns(event, tileId) && tileViewManager.destroyView(tileId);
    }
  );

  // Set bounds (batch)
  handleUI(
    IPC_CHANNELS.TILE_VIEW_SET_BOUNDS,
    (event, updates: BoundsUpdate[]): void => {
      if (Array.isArray(updates) && updates.every(({ id, bounds, visible, borderless }) => owns(event, id) &&
        (borderless === undefined || typeof borderless === 'boolean') &&
        (visible === undefined || typeof visible === 'boolean') &&
        bounds && [bounds.x, bounds.y, bounds.width, bounds.height].every(n => Number.isInteger(n) && Math.abs(n) <= maxCoordinate) &&
        bounds.width >= 0 && bounds.height >= 0)) tileViewManager.batchSetBounds(updates);
    }
  );

  // Navigate
  handleUI(
    IPC_CHANNELS.TILE_VIEW_NAVIGATE,
    (event, request: NavigateRequest): boolean => {
      return typeof request.url === 'string' && owns(event, request.id) && tileViewManager.navigate(request.id, request.url);
    }
  );

  // Go back
  handleUI(
    IPC_CHANNELS.TILE_VIEW_GO_BACK,
    (event, tileId: string): boolean => {
      return owns(event, tileId) && tileViewManager.goBack(tileId);
    }
  );

  // Go forward
  handleUI(
    IPC_CHANNELS.TILE_VIEW_GO_FORWARD,
    (event, tileId: string): boolean => {
      return owns(event, tileId) && tileViewManager.goForward(tileId);
    }
  );

  // Reload
  handleUI(
    IPC_CHANNELS.TILE_VIEW_RELOAD,
    (event, tileId: string): boolean => {
      return owns(event, tileId) && tileViewManager.reload(tileId);
    }
  );

  // Stop
  handleUI(
    IPC_CHANNELS.TILE_VIEW_STOP,
    (event, tileId: string): boolean => {
      return owns(event, tileId) && tileViewManager.stop(tileId);
    }
  );

  // Set muted
  handleUI(
    IPC_CHANNELS.TILE_VIEW_SET_MUTED,
    (event, request: MuteRequest): boolean => {
      return typeof request.muted === 'boolean' && owns(event, request.id) && tileViewManager.setMuted(request.id, request.muted);
    }
  );

  // Focus
  handleUI(
    IPC_CHANNELS.TILE_VIEW_FOCUS,
    (event, tileId: string): boolean => {
      return owns(event, tileId) && tileViewManager.focus(tileId);
    }
  );

  // Capture snapshot
  handleUI(
    IPC_CHANNELS.TILE_VIEW_CAPTURE,
    async (event, tileId: string): Promise<SnapshotResponse> => {
      if (!owns(event, tileId)) return { tileId, dataUrl: '' };
      const dataUrl = await tileViewManager.captureSnapshot(tileId);
      return { tileId, dataUrl };
    }
  );
}
