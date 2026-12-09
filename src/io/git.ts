import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const exec = promisify(execFile);

export async function git(root: string, args: string[], signal?: AbortSignal) {
  const { stdout } = await exec('git', ['-C', root, '-c', 'core.fsmonitor=false', ...args], {
    encoding: 'buffer',
    maxBuffer: 32 * 1024 * 1024,
    signal,
    windowsHide: true,
    env: {
      ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/iu.test(key))),
      GIT_OPTIONAL_LOCKS: '0'
    }
  });
  return stdout;
}

export function gitPaths(buffer: Buffer): { paths: string[]; invalid: boolean } {
  const paths = [];
  let invalid = false;
  let start = 0;
  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
  for (let end = buffer.indexOf(0); end >= 0; end = buffer.indexOf(0, start)) {
    try {
      paths.push(decoder.decode(buffer.subarray(start, end)));
    } catch {
      invalid = true;
    }
    start = end + 1;
  }
  return { paths, invalid };
}
