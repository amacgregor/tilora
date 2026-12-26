export function isYouTubeDesktop(origin: string): boolean {
  return origin === 'https://www.youtube.com' || origin === 'https://youtube.com';
}

export function isShortsPath(pathname: string): boolean {
  return /^\/shorts\/[\w-]+\/?$/.test(pathname);
}
