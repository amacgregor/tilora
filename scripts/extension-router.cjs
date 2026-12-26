// Local build patch for electron-chrome-extensions 4.10.0. Fail the build on
// router drift. Do not mutate node_modules or replace Electron IPC globally.
function ownsExtension(event, id) {
  if (typeof id !== 'string' || !/^[a-p]{32}$/.test(id)) return false;
  try {
    const source = event.type === 'frame' ? event.senderFrame?.url :
      event.type === 'service-worker' ? event.serviceWorker?.scope : undefined;
    const url = URL.parse(source);
    return url?.protocol === 'chrome-extension:' && url.host === id;
  } catch {
    return false;
  }
}

module.exports = function patchRouter(source) {
  function replaceOnce(anchor, replacement) {
    if (source.split(anchor).length !== 2) throw new Error('Review extension adapter change: ' + anchor);
    source = source.replace(anchor, replacement);
  }
  for (const signature of [
    'this.onRouterMessage = async (event, extensionId, handlerName, ...args) => {',
    'this.onAddListener = (event, extensionId, eventName) => {',
    'this.onRemoveListener = (event, extensionId, eventName) => {',
  ]) {
    replaceOnce(signature, signature + '\n      if (!ownsExtension(event, extensionId)) return;');
  }
  for (const target of ['import_electron9.ipcMain', 'serviceWorker.ipc']) {
    replaceOnce(target + '.handle("crx-msg-remote", this.onRemoteMessage);', '');
  }
  return source + '\n' + ownsExtension.toString();
};
module.exports.ownsExtension = ownsExtension;
