/**
 * ProfileManager - Manages browser profiles for session isolation
 */

import { app } from 'electron';
import * as fs from 'fs';
import * as path from 'path';
import type { Profile, ProfilesState } from '@shared/profile';
import { createDefaultProfile, createDefaultProfilesState, createProfile as createNewProfile } from '@shared/profile';

const PROFILES_FILE = 'tilora-profiles.json';

/**
 * Get the user data path
 */
function getUserDataPath(): string {
  return app.getPath('userData');
}

/**
 * Get the path to the profiles file
 */
function getProfilesPath(): string {
  return path.join(getUserDataPath(), PROFILES_FILE);
}

/**
 * Manages browser profiles for per-window session isolation
 */
export class ProfileManager {
  private state: ProfilesState;

  constructor() {
    this.state = this.loadProfiles();
  }

  /**
   * Load profiles from disk
   */
  private loadProfiles(): ProfilesState {
    const profilesPath = getProfilesPath();

    try {
      if (fs.existsSync(profilesPath)) {
        const data = fs.readFileSync(profilesPath, 'utf-8');
        const state = JSON.parse(data) as ProfilesState;

        if (state.version && Array.isArray(state.profiles)) {
          // Ensure default profile exists
          if (!state.profiles.find(p => p.id === 'default')) {
            state.profiles.unshift(createDefaultProfile());
            state.defaultProfileId = 'default';
            this.saveProfiles(state);
          }
          return state;
        }
      }
    } catch (error) {
      console.error('[ProfileManager] Failed to load profiles:', error);
    }

    // Create default state
    const defaultState = createDefaultProfilesState();
    this.saveProfiles(defaultState);
    return defaultState;
  }

  /**
   * Save profiles to disk
   */
  private saveProfiles(state: ProfilesState): boolean {
    const profilesPath = getProfilesPath();

    try {
      const data = JSON.stringify(state, null, 2);
      fs.writeFileSync(profilesPath, data, 'utf-8');
      return true;
    } catch (error) {
      console.error('[ProfileManager] Failed to save profiles:', error);
      return false;
    }
  }

  /**
   * Get all profiles
   */
  getAllProfiles(): Profile[] {
    return [...this.state.profiles];
  }

  /**
   * Get a profile by ID
   */
  getProfile(profileId: string): Profile | null {
    return this.state.profiles.find(p => p.id === profileId) || null;
  }

  /**
   * Get the default profile
   */
  getDefaultProfile(): Profile {
    const profile = this.state.profiles.find(p => p.id === this.state.defaultProfileId);
    if (profile) return profile;

    // Fallback to first profile or create default
    const firstProfile = this.state.profiles[0];
    if (firstProfile) {
      return firstProfile;
    }

    const defaultProfile = createDefaultProfile();
    this.state.profiles.push(defaultProfile);
    this.state.defaultProfileId = defaultProfile.id;
    this.saveProfiles(this.state);
    return defaultProfile;
  }

  /**
   * Create a new profile
   */
  createProfile(name: string, color?: string): Profile {
    const profile = createNewProfile(name, color);
    this.state.profiles.push(profile);
    this.saveProfiles(this.state);
    console.log(`[ProfileManager] Created profile: ${profile.name} (${profile.id})`);
    return profile;
  }

  /**
   * Update a profile
   */
  updateProfile(profileId: string, updates: Partial<Pick<Profile, 'name' | 'color'>>): Profile | null {
    const profile = this.state.profiles.find(p => p.id === profileId);
    if (!profile) return null;

    if (updates.name !== undefined) profile.name = updates.name;
    if (updates.color !== undefined) profile.color = updates.color;

    this.saveProfiles(this.state);
    return profile;
  }

  /**
   * Delete a profile
   * Cannot delete the default profile or the last remaining profile
   */
  deleteProfile(profileId: string): boolean {
    // Cannot delete default profile
    if (profileId === 'default') {
      console.warn('[ProfileManager] Cannot delete default profile');
      return false;
    }

    // Cannot delete last profile
    if (this.state.profiles.length <= 1) {
      console.warn('[ProfileManager] Cannot delete last profile');
      return false;
    }

    const index = this.state.profiles.findIndex(p => p.id === profileId);
    if (index === -1) return false;

    this.state.profiles.splice(index, 1);

    // Update default if needed
    if (this.state.defaultProfileId === profileId) {
      this.state.defaultProfileId = this.state.profiles[0]?.id || 'default';
    }

    this.saveProfiles(this.state);
    console.log(`[ProfileManager] Deleted profile: ${profileId}`);
    return true;
  }

  /**
   * Set the default profile
   */
  setDefaultProfile(profileId: string): boolean {
    if (!this.state.profiles.find(p => p.id === profileId)) {
      return false;
    }

    this.state.defaultProfileId = profileId;
    this.saveProfiles(this.state);
    return true;
  }

  /**
   * Check if a profile exists
   */
  hasProfile(profileId: string): boolean {
    return this.state.profiles.some(p => p.id === profileId);
  }

  /**
   * Ensure a profile exists, returning default if not found
   */
  ensureProfile(profileId: string): Profile {
    const profile = this.getProfile(profileId);
    if (profile) return profile;
    return this.getDefaultProfile();
  }
}

// Singleton instance
export const profileManager = new ProfileManager();
