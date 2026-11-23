import { contextBridge } from 'electron';

export function configureYouTubePlayback(origin: string): void {
  if (!['https://www.youtube.com', 'https://youtube.com', 'https://m.youtube.com'].includes(origin)) return;
  contextBridge.executeInMainWorld({
    // Electron serializes this function. Keep it independent of the preload context.
    func: () => {
      if (!window.MediaSource?.isTypeSupported('video/mp4; codecs="avc1.42E01E"')) return;

      const nativeSupport = MediaSource.isTypeSupported.bind(MediaSource);
      MediaSource.isTypeSupported = function (...args: [string]): boolean {
        const [type] = args;
        if (typeof type === 'string' && /^\s*video\//i.test(type)) {
          const codecs = /;\s*codecs\s*=\s*(?:"([^"]*)"|([^;\s]+))/i.exec(type);
          const names = (codecs?.[1] ?? codecs?.[2] ?? '').split(',');
          if (names.some(name => /^(?:av01|vp0?[89])(?:\.|$)/i.test(name.trim()))) return false;
        }
        return nativeSupport(...args);
      };
    },
  });
}

if (process.isMainFrame) configureYouTubePlayback(location.origin);
