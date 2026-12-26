/**
 * Persistence service for saving/loading app state
 * Supports multiple windows with per-window state files
 */

import { randomUUID } from 'node:crypto';
import { app } from 'electron';
import * as fs from 'fs';
import * as path from 'path';
import { type AppState, type WindowsState, createDefaultAppState, generateWindowId } from '@shared/workspace';

const WINDOWS_FILE = 'tilora-windows.json';
const STATE_FILE_PREFIX = 'tilora-state-';

/**
 * Get the user data path
 */
function getUserDataPath(): string {
  return app.getPath('userData');
}

/**
 * Get the path to the windows tracking file
 */
function getWindowsStatePath(): string {
  return path.join(getUserDataPath(), WINDOWS_FILE);
}

/**
 * Get the path to a specific window's state file
 */
function getWindowStatePath(windowId: string): string {
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(windowId)) throw new Error('Invalid window ID');
  return path.join(getUserDataPath(), `${STATE_FILE_PREFIX}${windowId}.json`);
}

/**
 * Load the master windows state (list of all window IDs)
 */
export function loadWindowsState(): WindowsState {
  const statePath = getWindowsStatePath();

  try {
    if (fs.existsSync(statePath)) {
      const data = fs.readFileSync(statePath, 'utf-8');
      const state = JSON.parse(data) as WindowsState;
      if (state.version && Array.isArray(state.windowIds)) {
        return { ...state, windowIds: state.windowIds.filter(id => typeof id === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(id)) };
      }
    }
  } catch (error) {
    console.error('Failed to load windows state:', error);
  }

  if (fs.existsSync(statePath)) throw new Error('Invalid saved window index');
  return { version: 1, windowIds: [] };
}

export function writeAtomicSync(statePath: string, data: string): void {
  const temporary = statePath + '.' + randomUUID() + '.tmp';
  try {
    fs.writeFileSync(temporary, data, { mode: 0o600 });
    fs.renameSync(temporary, statePath);
  } finally {
    fs.rmSync(temporary, { force: true });
  }
}

/**
 * Save the master windows state
 */
export function saveWindowsState(state: WindowsState): boolean {
  const statePath = getWindowsStatePath();

  try {
    const data = JSON.stringify(state, null, 2);
    writeAtomicSync(statePath, data);
    return true;
  } catch (error) {
    console.error('Failed to save windows state:', error);
    return false;
  }
}

/**
 * Register a new window ID in the master state
 */
export function registerWindow(windowId: string): void {
  const state = loadWindowsState();
  if (!state.windowIds.includes(windowId)) {
    state.windowIds.push(windowId);
    if (!saveWindowsState(state)) throw new Error('Window index write failed');
  }
}

/**
 * Unregister a window ID from the master state
 */
export function unregisterWindow(windowId: string): void {
  const state = loadWindowsState();
  const index = state.windowIds.indexOf(windowId);
  if (index !== -1) {
    state.windowIds.splice(index, 1);
    if (!saveWindowsState(state)) throw new Error('Window index write failed');
  }
}

/**
 * Load app state for a specific window
 */
export function loadAppState(windowId?: string): AppState {
  // If no windowId provided, try to load from legacy single-file format
  // or create a new window state
  if (!windowId) {
    // Check for legacy state file and migrate if needed
    const legacyPath = path.join(getUserDataPath(), 'tilora-state.json');
    if (fs.existsSync(legacyPath)) {
      try {
        const data = fs.readFileSync(legacyPath, 'utf-8');
        const state = JSON.parse(data) as AppState;

        // Migrate: add windowId if missing
        if (!state.windowId) {
          state.windowId = generateWindowId();
        }

        // Save to new format and delete legacy
        if (!saveInitialState(state)) throw new Error('Migration write failed');
        registerWindow(state.windowId);
        fs.unlinkSync(legacyPath);

        return state;
      } catch (error) {
        console.error('Failed to migrate legacy state:', error);
      }
    }

    // Create new window state
    const newWindowId = generateWindowId();
    const newState = createDefaultAppState(newWindowId);
    if (!saveInitialState(newState)) throw new Error('Initial window write failed');
    registerWindow(newWindowId);
    return newState;
  }

  const statePath = getWindowStatePath(windowId);

  try {
    if (fs.existsSync(statePath)) {
      const data = fs.readFileSync(statePath, 'utf-8');
      const state = JSON.parse(data) as AppState;

      // Validate basic structure
      if (state.version && Array.isArray(state.workspaces) && state.workspaces.some(w => w.id === state.activeWorkspaceId)) {
        // Ensure windowId is set
        state.windowId = windowId;

        if (typeof state.profileId !== 'string' || !state.profileId) throw new Error('Missing profile ID');
        return state;
      }
    }
  } catch (error) {
    console.error('Failed to load app state for window:', windowId, error);
  }

  throw new Error('Invalid or unavailable saved window');
}

/**
 * Save app state for a specific window
 */
export function saveInitialState(state: AppState): boolean {
  if (!state.windowId) {
    console.error('Cannot save state without windowId');
    return false;
  }

  const statePath = getWindowStatePath(state.windowId);

  try {
    const data = JSON.stringify(state, null, 2);
    writeAtomicSync(statePath, data);
    return true;
  } catch (error) {
    console.error('Failed to save app state:', error);
    return false;
  }
}

interface StateWriter {
  latest?: AppState;
  done: Promise<boolean>;
}

const writes = new Map<string, StateWriter>();

export function saveAppState(state: AppState): Promise<boolean> {
  const file = getWindowStatePath(state.windowId);
  const active = writes.get(file);
  if (active) {
    active.latest = state;
    return active.done;
  }

  const writer: StateWriter = { latest: state, done: Promise.resolve(true) };
  writes.set(file, writer);
  writer.done = (async () => {
    let saved = false;
    try {
      while (writer.latest) {
        const snapshot = writer.latest;
        writer.latest = undefined;
        const temporary = file + '.' + randomUUID() + '.tmp';
        try {
          await fs.promises.writeFile(temporary, JSON.stringify(snapshot), { mode: 0o600 });
          await fs.promises.rename(temporary, file);
          saved = true;
        } catch (error) {
          saved = false;
          console.error('Failed to save workspace', error);
          await fs.promises.rm(temporary, { force: true }).catch(() => {});
        }
      }
      return saved;
    } finally {
      writes.delete(file);
    }
  })();
  return writer.done;
}

export function pendingStateWrites(): Promise<unknown> | undefined {
  return writes.size ? Promise.all(Array.from(writes.values(), writer => writer.done)) : undefined;
}

/**
 * Delete a window's state file
 */
export function deleteWindowState(windowId: string): boolean {
  const statePath = getWindowStatePath(windowId);

  try {
    if (fs.existsSync(statePath)) {
      fs.unlinkSync(statePath);
    }
    unregisterWindow(windowId);
    return true;
  } catch (error) {
    console.error('Failed to delete window state:', error);
    return false;
  }
}

/**
 * Get all registered window IDs
 */
export function getAllWindowIds(): string[] {
  return loadWindowsState().windowIds;
}

/**
 * Clear all state (for testing/reset)
 */
export function clearAllState(): boolean {
  try {
    const windowsState = loadWindowsState();

    // Delete all window state files
    for (const windowId of windowsState.windowIds) {
      const statePath = getWindowStatePath(windowId);
      if (fs.existsSync(statePath)) {
        fs.unlinkSync(statePath);
      }
    }

    // Delete windows state file
    const windowsStatePath = getWindowsStatePath();
    if (fs.existsSync(windowsStatePath)) {
      fs.unlinkSync(windowsStatePath);
    }

    // Delete legacy state file if exists
    const legacyPath = path.join(getUserDataPath(), 'tilora-state.json');
    if (fs.existsSync(legacyPath)) {
      fs.unlinkSync(legacyPath);
    }

    return true;
  } catch (error) {
    console.error('Failed to clear all state:', error);
    return false;
  }
}

// Called only before any windows or workspace writers exist.
export function deleteProfileWindows(profileId: string): void {
  for (const id of getAllWindowIds()) {
    const file = getWindowStatePath(id);
    if (!fs.existsSync(file)) continue;
    const saved = JSON.parse(fs.readFileSync(file, 'utf8')) as AppState;
    if (saved.profileId === profileId && !deleteWindowState(id)) throw new Error('Window cleanup failed');
  }
}
