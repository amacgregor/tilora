import { app, dialog } from 'electron';
import { clearAllState, getAllWindowIds } from './persistence';

export async function initializeWindows(manager: {
  createWindow(): unknown;
  restoreAllWindows(): number;
}): Promise<void> {
  if (getAllWindowIds().length) {
    const { response } = await dialog.showMessageBox({
      type: 'question', title: 'Restore Session',
      message: 'Restore your previous windows and workspaces?',
      detail: 'Discard deletes the saved session. Cancel quits and keeps it for next time.',
      buttons: ['Restore Session', 'Discard Saved Session', 'Cancel'],
      defaultId: 0, cancelId: 2, noLink: true,
    });
    if (response === 0) {
      const skipped = manager.restoreAllWindows();
      if (skipped) {
        await dialog.showMessageBox({
          type: 'warning', message: 'Some saved windows could not be restored.',
          detail: 'Tilora kept their files. Check the window data and profile settings before trying again.',
        });
      }
      return;
    }
    if (response !== 1 || !clearAllState()) {
      app.quit();
      return;
    }
  }
  manager.createWindow();
}
