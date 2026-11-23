/**
 * Preload script for profile selector dialog
 */

import { contextBridge, ipcRenderer } from 'electron';
import { IPC_CHANNELS } from '@shared/ipc-channels';
import type { Profile } from '@shared/profile';

const api = {
  // Get all profiles
  getProfiles: async (): Promise<Profile[]> =>
    ipcRenderer.invoke(IPC_CHANNELS.PROFILE_LIST) as Promise<Profile[]>,
  getDefaultProfile: async (): Promise<Profile> =>
    ipcRenderer.invoke(IPC_CHANNELS.PROFILE_GET_DEFAULT) as Promise<Profile>,
  resizeDialog: (height: number): void => {
    ipcRenderer.send(IPC_CHANNELS.PROFILE_SELECTOR_RESIZE, height);
  },

  // Create a new profile
  createProfile: async (name: string, color?: string): Promise<Profile> =>
    ipcRenderer.invoke(IPC_CHANNELS.PROFILE_CREATE, name, color) as Promise<Profile>,

  // Send selected profile result
  selectProfile: (profileId: string): void => {
    ipcRenderer.send(IPC_CHANNELS.PROFILE_SELECTOR_RESULT, { profileId });
  },

  // Cancel selection (close dialog without creating window)
  cancel: (): void => {
    ipcRenderer.send(IPC_CHANNELS.PROFILE_SELECTOR_RESULT, { cancelled: true });
  },
};

contextBridge.exposeInMainWorld('profileSelector', api);
