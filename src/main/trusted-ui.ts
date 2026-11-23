import { ipcMain, type BrowserWindow, type IpcMainInvokeEvent, type WebContents } from 'electron';
import { pathToFileURL } from 'node:url';

type Role = 'workspace' | 'selector' | 'overlay';
const pages = new WeakMap<WebContents, { role: Role; url: string }>();

export function registerPage(window: BrowserWindow, role: Role, file: string): void {
  const contents = window.webContents;
  pages.set(contents, { role, url: pathToFileURL(file).href });
  contents.on('will-navigate', event => event.preventDefault());
  contents.on('will-attach-webview', event => event.preventDefault());
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
}

export function trusted(event: Pick<IpcMainInvokeEvent, 'sender' | 'senderFrame'>, roles: readonly Role[]): boolean {
  const page = pages.get(event.sender);
  const frame = event.senderFrame;
  return !!page && !!frame && frame === event.sender.mainFrame && frame.url === page.url && roles.includes(page.role);
}

export function handleUI<Args extends unknown[], Result>(
  channel: string, handler: (event: IpcMainInvokeEvent, ...args: Args) => Result,
  roles: readonly Role[] = ['workspace'],
): void {
  ipcMain.handle(channel, (event, ...args: Args) => {
    if (!trusted(event, roles)) throw new Error('Unexpected IPC sender');
    return handler(event, ...args);
  });
}
