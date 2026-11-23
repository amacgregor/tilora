/** Profile selector dialog logic. */
export {};

interface Profile { id: string; name: string; color: string; createdAt: number }
interface ProfileSelectorAPI {
  getProfiles: () => Promise<Profile[]>;
  getDefaultProfile: () => Promise<Profile>;
  createProfile: (name: string, color?: string) => Promise<Profile>;
  resizeDialog: (height: number) => void;
  selectProfile: (profileId: string) => void;
  cancel: () => void;
}
declare global { interface Window { profileSelector: ProfileSelectorAPI } }

const PROFILE_COLORS = [
  { name: 'Blue', value: '#3b82f6' }, { name: 'Green', value: '#10b981' },
  { name: 'Amber', value: '#f59e0b' }, { name: 'Red', value: '#ef4444' },
  { name: 'Violet', value: '#8b5cf6' }, { name: 'Pink', value: '#ec4899' },
  { name: 'Cyan', value: '#06b6d4' }, { name: 'Orange', value: '#f97316' },
];
let selectedProfileId: string | null = null;
let selectedColor = PROFILE_COLORS[0]!.value;
let defaultProfileId: string | null = null;

function element<T extends HTMLElement>(id: string): T {
  return document.getElementById(id) as T;
}

function resizeDialog(): void {
  const list = element<HTMLElement>('profileList');
  const height = element<HTMLElement>('dialogHeader').offsetHeight + Math.min(310, list.scrollHeight) +
    element<HTMLElement>('newProfileSection').offsetHeight + element<HTMLElement>('dialogFooter').offsetHeight;
  window.profileSelector.resizeDialog(height);
}

function showError(message: string): void {
  const error = element<HTMLElement>('profileError');
  error.textContent = message;
  error.hidden = !message;
  element<HTMLInputElement>('profileName').setAttribute('aria-invalid', message ? 'true' : 'false');
  resizeDialog();
}

function selectProfile(profileId: string | null): void {
  selectedProfileId = profileId;
  element<HTMLButtonElement>('selectBtn').disabled = !profileId;
  document.querySelectorAll<HTMLInputElement>('input[name="profile"]').forEach(radio => {
    radio.checked = radio.value === profileId;
  });
}

function renderProfiles(profiles: Profile[]): void {
  const list = element<HTMLElement>('profileList');
  list.replaceChildren();
  for (const profile of profiles) {
    const label = document.createElement('label');
    label.className = 'profile-item';
    const radio = document.createElement('input');
    radio.type = 'radio'; radio.name = 'profile'; radio.value = profile.id;
    radio.checked = profile.id === selectedProfileId;
    radio.addEventListener('change', () => selectProfile(profile.id));
    label.addEventListener('dblclick', () => window.profileSelector.selectProfile(profile.id));
    const swatch = document.createElement('span');
    swatch.className = 'profile-color'; swatch.style.backgroundColor = profile.color;
    const info = document.createElement('span'); info.className = 'profile-info';
    const name = document.createElement('span'); name.className = 'profile-name'; name.textContent = profile.name;
    const meta = document.createElement('span'); meta.className = 'profile-meta';
    meta.textContent = profile.id === defaultProfileId ? 'Default profile' : 'Custom profile';
    info.append(name, meta); label.append(radio, swatch, info); list.append(label);
  }
  resizeDialog();
}

function renderColorPicker(): void {
  const picker = element<HTMLElement>('colorPicker');
  picker.replaceChildren();
  for (const color of PROFILE_COLORS) {
    const label = document.createElement('label'); label.className = 'color-option'; label.title = color.name;
    const radio = document.createElement('input');
    radio.type = 'radio'; radio.name = 'profile-color'; radio.value = color.value;
    radio.setAttribute('aria-label', color.name); radio.checked = color.value === selectedColor;
    radio.addEventListener('change', () => { selectedColor = color.value; });
    const swatch = document.createElement('span'); swatch.style.backgroundColor = color.value;
    label.append(radio, swatch); picker.append(label);
  }
}

function setupEventListeners(): void {
  const showButton = element<HTMLButtonElement>('showNewProfileBtn');
  const form = element<HTMLElement>('newProfileForm');
  const nameInput = element<HTMLInputElement>('profileName');
  const createButton = element<HTMLButtonElement>('createNewProfile');
  const closeForm = (): void => {
    form.classList.remove('visible'); showButton.classList.remove('hidden'); nameInput.value = '';
    showError(''); resizeDialog(); showButton.focus();
  };
  showButton.addEventListener('click', () => {
    showButton.classList.add('hidden'); form.classList.add('visible'); resizeDialog(); nameInput.focus();
  });
  element<HTMLButtonElement>('cancelNewProfile').addEventListener('click', closeForm);
  nameInput.addEventListener('input', () => { if (!element<HTMLElement>('profileError').hidden) showError(''); });
  const createProfile = async (): Promise<void> => {
    const name = nameInput.value.trim();
    if (!name) { showError('Enter a profile name.'); nameInput.focus(); return; }
    createButton.disabled = true;
    try {
      const profile = await window.profileSelector.createProfile(name, selectedColor);
      const profiles = await window.profileSelector.getProfiles();
      selectProfile(profile.id); renderProfiles(profiles); closeForm();
      element<HTMLButtonElement>('selectBtn').focus();
    } catch (error) {
      showError(error instanceof Error ? error.message : 'Could not create profile. Try again.');
    } finally { createButton.disabled = false; }
  };
  createButton.addEventListener('click', () => { void createProfile(); });
  element<HTMLButtonElement>('cancelBtn').addEventListener('click', () => window.profileSelector.cancel());
  element<HTMLButtonElement>('selectBtn').addEventListener('click', () => {
    if (selectedProfileId) window.profileSelector.selectProfile(selectedProfileId);
  });
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape') {
      event.preventDefault();
      if (form.classList.contains('visible')) closeForm(); else window.profileSelector.cancel();
    } else if (event.key === 'Enter' && form.classList.contains('visible') && document.activeElement === nameInput) {
      event.preventDefault(); createButton.click();
    } else if (event.key === 'Enter' && !form.classList.contains('visible') && selectedProfileId &&
               document.activeElement?.tagName !== 'BUTTON') {
      window.profileSelector.selectProfile(selectedProfileId);
    }
  });
}

async function init(): Promise<void> {
  renderColorPicker(); setupEventListeners();
  try {
    const [profiles, defaultProfile] = await Promise.all([
      window.profileSelector.getProfiles(), window.profileSelector.getDefaultProfile(),
    ]);
    defaultProfileId = defaultProfile?.id ?? null;
    selectProfile(profiles.find(profile => profile.id === defaultProfileId)?.id ?? profiles[0]?.id ?? null);
    renderProfiles(profiles);
  } catch (error) {
    console.error('[ProfileSelector] Failed to load profiles:', error);
    element<HTMLElement>('profileList').textContent = 'Could not load profiles. Close this window and try again.';
    resizeDialog();
  }
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', () => { void init(); });
} else { void init(); }
