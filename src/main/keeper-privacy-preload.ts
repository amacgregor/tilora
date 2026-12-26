import { contextBridge } from 'electron';

// Tilora has no built-in credential or address store. The browser API adapter's
// ChromeSetting stubs never complete callbacks, which blocks Keeper startup.
contextBridge.executeInMainWorld({ func: () => {
  type Setting = {
    get: (details: unknown, callback?: (value: { value: boolean; levelOfControl: string }) => void) => unknown;
    set: (details: { value: boolean }, callback?: () => void) => unknown;
    clear: (details: unknown, callback?: () => void) => unknown;
  };
  const chrome = (globalThis as typeof globalThis & { chrome?: {
    runtime?: { id?: string }; privacy?: { services?: Record<string, Setting> };
  } }).chrome;
  if (chrome?.runtime?.id !== 'bfogiafebfohielmmehodmfbbebbbpei') return;
  for (const name of ['passwordSavingEnabled', 'autofillAddressEnabled', 'autofillCreditCardEnabled']) {
    const setting = chrome.privacy?.services?.[name];
    if (!setting) continue;
    setting.get = (_details, callback) => {
      const value = { value: false, levelOfControl: 'not_controllable' };
      return callback ? callback(value) : Promise.resolve(value);
    };
    setting.clear = (_details, callback) => callback ? callback() : Promise.resolve();
    setting.set = (details, callback) => {
      if (details.value) throw new Error('Built-in autofill is unavailable in Tilora');
      return callback ? callback() : Promise.resolve();
    };
  }
} });
