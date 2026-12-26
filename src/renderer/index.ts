import './styles/main.css';
import { WINDOW_CONFIG } from '@shared/constants';
import { TileManager } from './layout/tile-manager';
import type { AppState, WorkspaceUpdate } from '@shared/workspace';
import { createDefaultWorkspace } from '@shared/workspace';

/**
 * Tilora - Tiled Workspace Browser
 */

export class TiloraApp {
  private urlBar: HTMLInputElement;
  private lastMenuState = '';
  private editingAddress = false;
  private btnBack: HTMLButtonElement;
  private btnForward: HTMLButtonElement;
  private btnMute: HTMLButtonElement;
  private btnReload: HTMLButtonElement;
  private btnSplitV: HTMLButtonElement;
  private btnSplitH: HTMLButtonElement;
  private btnWorkspace: HTMLButtonElement;
  private workspaceName: HTMLInputElement;
  private editingWorkspaceId: string | null = null;
  private profileIndicator: HTMLElement;
  private tileContainer: HTMLElement;
  private tileManager: TileManager;

  // Workspace state
  private appState: AppState | null = null;
  private switching = false;
  private switchGeneration = 0;
  private activeWorkspaceIndex: number = 0;
  private saveTimeout: ReturnType<typeof setTimeout> | null = null;
  private readonly SAVE_DEBOUNCE_MS = 1000;

  constructor() {
    document.documentElement.style.setProperty('--toolbar-height', WINDOW_CONFIG.toolbarHeight + 'px');
    this.urlBar = document.getElementById('url-bar') as HTMLInputElement;
    this.btnBack = document.getElementById('btn-back') as HTMLButtonElement;
    this.btnForward = document.getElementById('btn-forward') as HTMLButtonElement;
    this.btnMute = document.getElementById('btn-mute') as HTMLButtonElement;
    this.btnReload = document.getElementById('btn-reload') as HTMLButtonElement;
    this.btnSplitV = document.getElementById('btn-split-v') as HTMLButtonElement;
    this.btnSplitH = document.getElementById('btn-split-h') as HTMLButtonElement;
    this.btnWorkspace = document.getElementById('btn-workspace') as HTMLButtonElement;
    this.workspaceName = document.getElementById('workspace-name') as HTMLInputElement;
    this.profileIndicator = document.getElementById('profile-indicator') as HTMLElement;
    this.tileContainer = document.getElementById('tile-container') as HTMLElement;

    // Create tile manager (will be restored from saved state)
    this.tileManager = new TileManager(this.tileContainer);

    // Setup callbacks
    this.tileManager.setCallbacks({
      onMenuChange: () => this.updateTileMenu(),
      onFocusChange: (tileId) => this.onTileFocused(tileId),
      onUrlChange: tileId => this.onUrlChanged(tileId),
      onTitleChange: (tileId, title) => this.onTitleChanged(tileId, title),
    });

    // Auto-save on state changes
    this.tileManager.setOnStateChange(() => this.scheduleSave());

    this.setupEventListeners();
    this.setupIPCListeners();

    // Load saved state
    void this.loadState();
  }

  /**
   * Load app state from persistence
   */
  private async loadState(): Promise<void> {
    try {
      this.appState = await window.tilora.loadAppState();

      // Find active workspace index
      this.activeWorkspaceIndex = this.appState.workspaces.findIndex(
        w => w.id === this.appState!.activeWorkspaceId
      );
      if (this.activeWorkspaceIndex < 0) this.activeWorkspaceIndex = 0;

      // Restore active workspace
      const activeWorkspace = this.appState.workspaces[this.activeWorkspaceIndex];
      if (activeWorkspace) {
        const generation = this.switchGeneration;
        this.switching = true;
        await this.tileManager.restore(activeWorkspace);
        if (generation === this.switchGeneration) {
          this.switching = false;
          this.updateWorkspaceButton();
          this.syncAddress();
        }
      }

      // Load and display profile
      await this.loadProfile();
    } catch (error) {
      console.error('Failed to load app state:', error);
    }
    this.updateNavButtons();
  }

  /**
   * Load and display the current window's profile
   */
  private async loadProfile(): Promise<void> {
    try {
      const profile = await window.tilora.getWindowProfile();
      if (profile) {
        // Hide indicator for default profile, show for custom profiles
        if (profile.id === 'default') {
          this.profileIndicator.classList.add('default');
        } else {
          this.profileIndicator.classList.remove('default');
          const label = document.getElementById('profile-label');
          if (label) label.textContent = profile.name;
          this.profileIndicator.style.setProperty('--profile-color', profile.color);
          this.profileIndicator.title = `Profile: ${profile.name}`;
        }
      }
    } catch (error) {
      console.error('Failed to load profile:', error);
    }
  }

  /**
   * Schedule a debounced save
   */
  private scheduleSave(): void {
    if (this.saveTimeout) {
      clearTimeout(this.saveTimeout);
    }
    this.saveTimeout = setTimeout(() => { void this.saveState(); }, this.SAVE_DEBOUNCE_MS);
  }

  /**
   * Save current state to persistence
   */
  private async saveState(update = this.currentWorkspaceUpdate()): Promise<void> {
    if (!update) return;
    try {
      if (!await window.tilora.saveWorkspaces(update)) throw new Error('Workspace write failed');
    } catch (error) {
      console.error('Failed to save app state:', error);
    }
  }

  private currentWorkspaceUpdate(): WorkspaceUpdate | undefined {
    if (!this.appState || this.switching) return;
    const current = this.appState.workspaces[this.activeWorkspaceIndex];
    if (!current) return;
    const snapshot = this.tileManager.serialize(current.id, current.name);
    snapshot.createdAt = current.createdAt;
    this.appState.workspaces[this.activeWorkspaceIndex] = snapshot;
    return { activeWorkspaceId: current.id, workspaces: [snapshot] };
  }

  /**
   * Switch to a workspace by index
   */
  private switchWorkspace(index: number): void {
    if (!this.appState) return;
    if (index < 0 || index >= this.appState.workspaces.length) return;
    if (index === this.activeWorkspaceIndex) return;

    this.finishWorkspaceRename(true);
    const generation = ++this.switchGeneration;
    if (this.saveTimeout) clearTimeout(this.saveTimeout);
    const outgoing = this.currentWorkspaceUpdate()?.workspaces ?? [];
    const next = this.appState.workspaces[index]!;
    this.switching = true;
    this.activeWorkspaceIndex = index;
    this.appState.activeWorkspaceId = next.id;
    void window.tilora.saveWorkspaces({
      activeWorkspaceId: next.id, workspaces: [...outgoing, next],
    }).then(saved => { if (!saved) console.error('Workspace switch write failed'); }).catch(console.error);
    this.editingAddress = false;
    this.urlBar.value = '';
    this.updateWorkspaceButton();
    this.updateNavButtons();
    void this.tileManager.restore(next).then(() => {
      if (generation !== this.switchGeneration) return;
      this.switching = false;
      this.syncAddress();
      this.updateNavButtons();
      this.scheduleSave();
    }).catch(error => console.error('Workspace restore failed', error));
  }

  private startWorkspaceRename(): void {
    const workspace = this.appState?.workspaces[this.activeWorkspaceIndex];
    if (!workspace || this.editingWorkspaceId) return;
    this.editingWorkspaceId = workspace.id;
    this.workspaceName.value = workspace.name;
    this.btnWorkspace.hidden = true;
    this.workspaceName.hidden = false;
    this.workspaceName.focus();
    this.workspaceName.select();
  }

  private finishWorkspaceRename(save: boolean): void {
    if (!this.editingWorkspaceId) return;
    const id = this.editingWorkspaceId;
    this.editingWorkspaceId = null;
    const name = this.workspaceName.value.trim();
    this.workspaceName.hidden = true;
    this.btnWorkspace.hidden = false;
    const workspace = this.appState?.workspaces[this.activeWorkspaceIndex];
    if (save && name && workspace?.id === id && workspace.name !== name) {
      workspace.name = name;
      this.updateWorkspaceButton();
      // During restore, the stored workspace still has the complete tile layout.
      void this.saveState(this.switching ? { activeWorkspaceId: id, workspaces: [workspace] } : undefined);
    }
  }

  private createNewWorkspace(): void {
    if (!this.appState) return;
    this.appState.workspaces.push(createDefaultWorkspace(`Workspace ${this.appState.workspaces.length + 1}`));
    this.switchWorkspace(this.appState.workspaces.length - 1);
  }

  /**
   * Update workspace button text
   */
  private updateWorkspaceButton(): void {
    if (!this.appState) return;
    const workspace = this.appState.workspaces[this.activeWorkspaceIndex];
    if (workspace) {
      const label = document.getElementById('workspace-label');
      if (label) label.textContent = workspace.name;
      this.btnWorkspace.title = `Choose workspace · ${workspace.name} (${this.activeWorkspaceIndex + 1}/${this.appState.workspaces.length})`;
      this.btnWorkspace.setAttribute('aria-label', this.btnWorkspace.title);
    }
  }

  private onTileFocused(_tileId: string): void {
    this.editingAddress = false;
    this.syncAddress();
    this.updateNavButtons();
    this.scheduleSave();
  }

  private syncAddress(): void {
    if (this.editingAddress) return;
    const url = this.tileManager.getCurrentUrl();
    if (this.urlBar.value !== url) this.urlBar.value = url;
  }

  private onUrlChanged(tileId: string): void {
    // Update URL bar if this is the focused tile
    const focused = this.tileManager.getFocusedTile();
    if (focused?.id === tileId) {
      this.syncAddress();
      this.updateNavButtons();
    }
    this.scheduleSave();
  }

  private onTitleChanged(tileId: string, title: string): void {
    const focused = this.tileManager.getFocusedTile();
    if (focused?.id === tileId) {
      document.title = `${title} - Tilora`;
    }
    this.scheduleSave();
  }

  private setupEventListeners(): void {
    window.addEventListener('beforeunload', () => {
      const update = this.currentWorkspaceUpdate();
      if (update) window.tilora.flushWorkspaces(update);
    });

    const menuButton = document.getElementById('btn-menu') as HTMLButtonElement;
    const bindMenu = (button: HTMLButtonElement, open: (x: number, y: number) => Promise<void>): void => {
      button.addEventListener('click', () => {
        if (button.getAttribute('aria-expanded') === 'true') return;
        const bounds = button.getBoundingClientRect();
        button.setAttribute('aria-expanded', 'true');
        void open(bounds.left, bounds.bottom).catch(error => console.error('Could not open menu', error))
          .finally(() => button.setAttribute('aria-expanded', 'false'));
      });
    };
    bindMenu(menuButton, (x, y) => window.tilora.showAppMenu(x, y));
    bindMenu(this.btnWorkspace, (x, y) => window.tilora.showWorkspaceMenu(x, y));

    this.workspaceName.addEventListener('blur', () => this.finishWorkspaceRename(true));
    this.workspaceName.addEventListener('keydown', event => {
      if (event.isComposing || (event.key !== 'Enter' && event.key !== 'Escape')) return;
      event.preventDefault();
      this.finishWorkspaceRename(event.key === 'Enter');
      this.btnWorkspace.focus();
    });

    // URL bar - navigate on Enter
    this.urlBar.addEventListener('input', () => { this.editingAddress = true; });
    this.urlBar.addEventListener('blur', () => {
      this.editingAddress = false;
      this.syncAddress();
    });
    this.urlBar.addEventListener('keydown', (e) => {
      if (e.isComposing) return;
      if (e.key === 'Escape') {
        this.editingAddress = false;
        this.syncAddress();
        this.urlBar.select();
      }
      if (e.key === 'Enter') {
        this.editingAddress = false;
        void this.tileManager.navigate(this.urlBar.value);
      }
    });

    // Select all on focus
    this.urlBar.addEventListener('focus', () => {
      this.urlBar.select();
    });

    // Navigation buttons
    this.btnBack.addEventListener('click', () => {
      void this.tileManager.goBack();
    });

    this.btnForward.addEventListener('click', () => {
      void this.tileManager.goForward();
    });

    this.btnMute.addEventListener('click', () => { void this.tileManager.toggleMute(); });

    this.btnReload.addEventListener('click', () => {
      void this.tileManager.reload();
    });

    // Split buttons
    this.btnSplitV.addEventListener('click', () => {
      void this.tileManager.split('vertical');
    });

    this.btnSplitH.addEventListener('click', () => {
      void this.tileManager.split('horizontal');
    });
  }

  private setupIPCListeners(): void {
    // Workspace switching
    window.tilora.onSwitchWorkspace((index: number) => {
      this.switchWorkspace(index);
    });

    window.tilora.onRenameWorkspace(() => this.startWorkspaceRename());
    window.tilora.onNewWorkspace(() => {
      this.createNewWorkspace();
    });

    // Listen for menu commands from main process
    window.tilora.onSplitVertical(() => {
      void this.tileManager.split('vertical');
      this.scheduleSave();
    });

    window.tilora.onSplitHorizontal(() => {
      void this.tileManager.split('horizontal');
      this.scheduleSave();
    });

    window.tilora.onToggleTileZoom(() => this.tileManager.toggleZoom());
    window.tilora.onReopenClosedTile(() => { void this.tileManager.reopenClosedTile(); });
    window.tilora.onCloseTile(() => {
      void this.tileManager.closeTile();
      this.scheduleSave();
    });

    window.tilora.onFocusUrlBar(() => {
      this.urlBar.focus();
      this.urlBar.select();
    });

    window.tilora.onReloadTile(() => {
      void this.tileManager.reload();
      this.updateNavButtons();
    });

    window.tilora.onGoBack(() => {
      void this.tileManager.goBack();
      this.updateNavButtons();
    });

    window.tilora.onGoForward(() => {
      void this.tileManager.goForward();
      this.updateNavButtons();
    });

    // Directional focus navigation
    window.tilora.onFocusLeft(() => {
      this.tileManager.focusDirection('left');
    });

    window.tilora.onFocusRight(() => {
      this.tileManager.focusDirection('right');
    });

    window.tilora.onFocusUp(() => {
      this.tileManager.focusDirection('up');
    });

    window.tilora.onFocusDown(() => {
      this.tileManager.focusDirection('down');
    });

    // Tile swapping
    window.tilora.onSwapLeft(() => {
      this.tileManager.swapDirection('left');
    });

    window.tilora.onSwapRight(() => {
      this.tileManager.swapDirection('right');
    });

    window.tilora.onSwapUp(() => {
      this.tileManager.swapDirection('up');
    });

    window.tilora.onSwapDown(() => {
      this.tileManager.swapDirection('down');
    });

    // Directional resize
    window.tilora.onResizeLeft(() => {
      void this.tileManager.resizeInDirection('left');
    });

    window.tilora.onResizeRight(() => {
      void this.tileManager.resizeInDirection('right');
    });

    window.tilora.onResizeUp(() => {
      void this.tileManager.resizeInDirection('up');
    });

    window.tilora.onResizeDown(() => {
      void this.tileManager.resizeInDirection('down');
    });

    // Audio controls
    window.tilora.onToggleMute(() => {
      void this.tileManager.toggleMute();
    });

    window.tilora.onMuteAllExceptFocused(() => {
      void this.tileManager.muteAllExceptFocused();
    });

    window.tilora.onUnmuteAll(() => {
      void this.tileManager.unmuteAll();
    });
  }

  private updateTileMenu(): void {
    const state = this.tileManager.getMenuState(!this.switching);
    const playing = this.tileManager.getFocusedTile()?.isAudioPlaying;
    const audio = state.muted ? 'muted' : playing && state.hasTile ? 'playing' : 'quiet';
    this.btnMute.disabled = !state.hasTile;
    if (this.btnMute.dataset.audio !== audio) {
      this.btnMute.dataset.audio = audio;
      this.btnMute.setAttribute('aria-pressed', String(state.muted));
      this.btnMute.title = state.muted ? 'Unmute selected tile (Alt+M)' : 'Mute selected tile (Alt+M)';
      this.btnMute.setAttribute('aria-description', audio === 'playing' ? 'Playing audio' : '');
    }
    const key = JSON.stringify(state);
    if (key === this.lastMenuState) return;
    this.lastMenuState = key;
    void window.tilora.updateTileMenu(state).catch(console.error);
  }

  private updateNavButtons(): void {
    this.updateTileMenu();
    this.btnBack.disabled = this.switching || !this.tileManager.canGoBack();
    this.btnForward.disabled = this.switching || !this.tileManager.canGoForward();

    if (this.tileManager.isLoading()) {
      this.btnReload.dataset.loading = 'true';
      this.btnReload.title = 'Stop';
      this.btnReload.setAttribute('aria-label', 'Stop loading');
    } else {
      this.btnReload.dataset.loading = 'false';
      this.btnReload.title = 'Reload';
      this.btnReload.setAttribute('aria-label', 'Reload');
    }
  }
}

// Start app
document.addEventListener('DOMContentLoaded', () => {
  new TiloraApp();
});
