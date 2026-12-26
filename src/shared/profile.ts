/**
 * Profile types for per-window session isolation
 */


/**
 * A browser profile that isolates sessions between windows
 */
export interface Profile {
  id: string;
  name: string;
  color: string;
  createdAt: number;
  shortsAutoScroll?: boolean;
}

/**
 * Persisted profiles state
 */
export interface ProfilesState {
  version: number;
  profiles: Profile[];
  defaultProfileId: string;
  pendingDeletion?: string[];
}

/**
 * Available profile colors
 */
export const PROFILE_COLORS = [
  '#3b82f6', // blue
  '#10b981', // green
  '#f59e0b', // amber
  '#ef4444', // red
  '#8b5cf6', // violet
  '#ec4899', // pink
  '#06b6d4', // cyan
  '#f97316', // orange
] as const;

export type ProfileColor = typeof PROFILE_COLORS[number];

/**
 * Create a new profile with generated ID
 */
export function createProfile(name: string, color?: string): Profile {
  return {
    id: crypto.randomUUID(),
    name,
    color: color || PROFILE_COLORS[0],
    createdAt: Date.now(),
  };
}

/**
 * Create the default profile
 */
export function createDefaultProfile(): Profile {
  return {
    id: 'default',
    name: 'Default',
    color: PROFILE_COLORS[0],
    createdAt: Date.now(),
  };
}

/**
 * Create initial profiles state
 */
export function createDefaultProfilesState(): ProfilesState {
  const defaultProfile = createDefaultProfile();
  return {
    version: 1,
    profiles: [defaultProfile],
    defaultProfileId: defaultProfile.id,
  };
}

/**
 * Get session partition name for a profile
 */
export function getProfilePartition(profileId: string): string {
  // The default profile keeps the original partition so existing site data remains available.
  if (profileId === 'default') return 'persist:tilora';
  return `persist:tilora-profile-${profileId}`;
}
