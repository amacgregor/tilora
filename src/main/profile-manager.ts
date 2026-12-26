import { app } from 'electron';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { createDefaultProfilesState, createProfile, getProfilePartition, type Profile, type ProfilesState } from '@shared/profile';
import { deleteProfileWindows, writeAtomicSync } from './persistence';

const validId = (id: string): boolean => typeof id === 'string' && /^[a-z0-9_-]{1,128}$/.test(id);

function checkedName(name: string): string {
  if (typeof name !== 'string' || !name.trim() || name.trim().length > 80 || /[\r\n\t]/.test(name)) {
    throw new Error('Enter a profile name of 1–80 characters');
  }
  return name.trim();
}

function checkedColor(color: string): string {
  if (typeof color !== 'string' || !/^#[0-9a-f]{6}$/i.test(color)) throw new Error('Invalid profile color');
  return color;
}

export class ProfileManager {
  private readonly file = path.join(app.getPath('userData'), 'tilora-profiles.json');
  private state: ProfilesState;

  constructor() {
    if (!fs.existsSync(this.file)) {
      this.state = createDefaultProfilesState();
      this.commit(this.state);
      return;
    }
    // Preserve unreadable settings for recovery instead of overwriting them.
    const state = JSON.parse(fs.readFileSync(this.file, 'utf8')) as ProfilesState;
    if (state.version !== 1 || !Array.isArray(state.profiles) ||
        !state.profiles.every(p => validId(p.id) && checkedName(p.name) && checkedColor(p.color)) ||
        new Set(state.profiles.map(p => p.id)).size !== state.profiles.length ||
        !state.profiles.some(p => p.id === 'default') ||
        !state.profiles.some(p => p.id === state.defaultProfileId) ||
        (state.pendingDeletion !== undefined && (!Array.isArray(state.pendingDeletion) ||
          !state.pendingDeletion.every(id => validId(id) && !state.profiles.some(p => p.id === id))))) {
      throw new Error('Invalid profile settings');
    }
    this.state = state;
    // Only remove partitions at startup, before Chromium has opened any sessions.
    if (state.pendingDeletion?.length) {
      const remaining = state.pendingDeletion.filter(id => {
        try {
          const parent = path.join(app.getPath('sessionData'), 'Partitions');
          if (fs.existsSync(parent) && fs.lstatSync(parent).isSymbolicLink()) throw new Error('Unexpected partitions link');
          deleteProfileWindows(id);
          fs.rmSync(path.join(parent, getProfilePartition(id).slice('persist:'.length)), { recursive: true, force: true });
          return false;
        } catch (error) {
          console.error('Profile cleanup deferred', error);
          return true;
        }
      });
      this.commit({ ...state, pendingDeletion: remaining });
    }
  }

  private commit(next: ProfilesState): void {
    writeAtomicSync(this.file, JSON.stringify(next, null, 2));
    this.state = next;
  }

  getAllProfiles(): Profile[] { return [...this.state.profiles]; }
  getProfile(id: string): Profile | null { return this.state.profiles.find(p => p.id === id) ?? null; }
  getDefaultProfile(): Profile { return this.getProfile(this.state.defaultProfileId)!; }
  hasProfile(id: string): boolean { return !!this.getProfile(id); }

  createProfile(name: string, color?: string): Profile {
    const profile = createProfile(checkedName(name), color === undefined ? undefined : checkedColor(color));
    this.commit({ ...this.state, profiles: [...this.state.profiles, profile] });
    return profile;
  }

  updateProfile(id: string, updates: Partial<Pick<Profile, 'name' | 'color' | 'shortsAutoScroll'>>): Profile | null {
    const previous = this.getProfile(id);
    if (!previous) return null;
    const profile = { ...previous };
    if (updates.name !== undefined) profile.name = checkedName(updates.name);
    if (updates.color !== undefined) profile.color = checkedColor(updates.color);
    if (typeof updates.shortsAutoScroll === 'boolean') profile.shortsAutoScroll = updates.shortsAutoScroll;
    this.commit({ ...this.state, profiles: this.state.profiles.map(p => p === previous ? profile : p) });
    return profile;
  }

  deleteProfile(id: string): boolean {
    if (id === 'default' || id === this.state.defaultProfileId || !this.hasProfile(id)) return false;
    this.commit({ ...this.state, profiles: this.state.profiles.filter(p => p.id !== id),
      pendingDeletion: [...this.state.pendingDeletion ?? [], id] });
    return true;
  }

  setDefaultProfile(id: string): boolean {
    if (!this.hasProfile(id)) return false;
    this.commit({ ...this.state, defaultProfileId: id });
    return true;
  }
}

export const profileManager = new ProfileManager();
