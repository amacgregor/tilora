import { contextBridge, ipcRenderer } from 'electron';

// Electron initializes the extension's native chrome object as the document
// starts. Bind these missing tab methods to the calling extension's own ID.
if (location.protocol === 'chrome-extension:' && process.contextIsolated) {
  const id = location.hostname;
  const invoke = (method: string, ...args: unknown[]): Promise<unknown> =>
    ipcRenderer.invoke('crx-msg', id, method, ...args) as Promise<unknown>;
  const bridge = {
    create: (details: unknown) => invoke('tabs.create', details),
    query: (query: unknown) => invoke('tabs.query', query),
    get: (tabId: number) => invoke('tabs.get', tabId),
    remove: (tabId: number | number[]) => invoke('tabs.remove', tabId),
  };
  contextBridge.exposeInMainWorld('tiloraExtensionTabs', bridge);
  const install = (): void => {
    contextBridge.executeInMainWorld({ func: () => {
      type Callback = (result: unknown) => void;
      const scope = globalThis as typeof globalThis & {
        chrome?: { runtime?: { id?: string }; tabs?: Record<string, unknown> };
        tiloraExtensionTabs: Record<string, (value: unknown) => Promise<unknown>>;
      };
      const tabs = scope.chrome?.tabs;
      if (!tabs || scope.chrome?.runtime?.id !== location.hostname) return;
      for (const [name, call] of Object.entries(scope.tiloraExtensionTabs)) {
        if (typeof tabs[name] === 'function') continue;
        tabs[name] = (argument: unknown, callback?: Callback) => {
          const result = call(argument);
          return callback ? result.then(callback) : result;
        };
      }
    } });
  };
  install();
  document.addEventListener('readystatechange', install, { once: true });
}
