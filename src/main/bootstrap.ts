import { app, BrowserWindow } from 'electron';

// Acquire ownership before importing modules that read or write user data.
if (app.commandLine.hasSwitch('no-sandbox') || app.commandLine.hasSwitch('disable-renderer-sandbox')) {
  console.error('Tilora requires Chromium sandboxing.');
  app.exit(1);
} else if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.enableSandbox();
  app.on('second-instance', () => {
    const current = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0];
    if (current?.isMinimized()) current.restore();
    current?.focus();
  });
  void import(/* webpackMode: "eager" */ './index').catch(error => {
    console.error('Tilora startup failed', error);
    app.exit(1);
  });
}
