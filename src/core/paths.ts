import { lstat } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';

export class InputError extends Error {}

const windowsDevice = /^(?:CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³])(?:\.|$)/iu;

export function repoPath(value: string): string {
  if (isAbsolute(value) || /^[A-Za-z]:/.test(value) || /[\\\u0000]/u.test(value) ||
      value.split('/').some(part => part === '..')) {
    throw new InputError('Expected a path relative to the scan root');
  }
  const parts = value.split('/').filter(part => part && part !== '.');
  if (process.platform === 'win32' && parts.some(part =>
    /[:<>"|]|[. ]$/u.test(part) || windowsDevice.test(part))) {
    throw new InputError('Unsupported Windows path component');
  }
  return parts.join('/') || '.';
}

export function inside(root: string, path: string): string {
  const target = resolve(root, repoPath(path));
  const key = relative(root, target);
  if (isAbsolute(key) || key === '..' || key.startsWith('..' + sep)) {
    throw new InputError('Path escapes the scan root');
  }
  return target;
}

export async function checkedStat(root: string, key: string) {
  const target = inside(root, key);
  let current = root;
  for (const part of relative(root, target).split(sep).filter(Boolean)) {
    current = join(current, part);
    const info = await lstat(current);
    if (info.isSymbolicLink()) throw new InputError('Symbolic links are outside supported inventory');
    if (current === target) return info;
    if (!info.isDirectory()) throw new InputError('Expected a directory in path');
  }
  return lstat(root);
}
