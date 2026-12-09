import { lstat, readdir, realpath } from 'node:fs/promises';
import { extname, isAbsolute, relative, resolve, sep } from 'node:path';
import picomatch from 'picomatch';
import { git, gitPaths } from '../io/git.js';
import { checkedStat, InputError, inside, repoPath } from './paths.js';

export const kinds = {
  image: 'png jpg jpeg webp avif gif svg ico bmp',
  font: 'woff woff2 ttf otf eot',
  audio: 'mp3 wav ogg flac m4a',
  video: 'mp4 webm mov m4v'
} as const;
export type AssetKind = keyof typeof kinds;
const extensions = new Map(Object.entries(kinds).flatMap(([kind, list]) =>
  list.split(' ').map(extension => [extension, kind as AssetKind] as const)));
const source = /\.(?:[cm]?[jt]s|[jt]sx|css|html?|md|markdown|mdx|jsonc?|webmanifest|svg|scss|sass|less|vue|svelte)$/iu;
const omittedSource = /(?:^|\/)(?:package-lock\.json|npm-shrinkwrap\.json|tsconfig(?:\.[^/]+)?\.json|unused\.(?:config\.jsonc?|baseline\.json))$/u;
const hard = new Set(['.git', 'node_modules']);
const defaults = new Set(['dist', 'build', '.next', '.nuxt', 'coverage', '.cache', '.turbo', '.unused']);
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

export interface InventoryOptions {
  exclude?: string[];
  include?: string[];
  assets?: { include?: string[]; exclude?: string[]; extensions?: string[] };
}
export interface InventoryIssue { code: string; file?: string; offset?: number; severity?: 'warning' }
export interface InventoryAsset { id: string; kind: AssetKind; bytes: number }
export interface Inventory {
  mode: 'working-tree' | 'filesystem';
  assets: InventoryAsset[];
  sources: string[];
  manifests: string[];
  frameworkConfigs: string[];
  languageConfigs: string[];
  pnpmWorkspace: boolean;
  diagnostics: InventoryIssue[];
  excluded: string[];
}

export async function scanRoot(cwd: string, explicit?: string, signal?: AbortSignal) {
  const root = resolve(cwd, explicit ?? '.');
  try {
    if (!(await lstat(root)).isDirectory()) throw new InputError('Scan root must be a directory');
  } catch (error) {
    if (error instanceof Error && 'code' in error && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) {
      throw new InputError('Scan root must be an existing directory');
    }
    throw error;
  }
  const actual = await realpath(root);
  if (explicit !== undefined) return actual;
  try {
    const gitRoot = decoder.decode(await git(actual, ['rev-parse', '--show-toplevel'], signal)).replace(/\r?\n$/u, '');
    const child = relative(gitRoot, actual);
    return isAbsolute(gitRoot) && !isAbsolute(child) && child !== '..' && !child.startsWith('..' + sep) ? gitRoot : actual;
  } catch {
    signal?.throwIfAborted();
    return actual;
  }
}

export async function inventory(root: string, options: InventoryOptions = {}, signal?: AbortSignal): Promise<Inventory> {
  const result: Inventory = {
    mode: 'filesystem', assets: [], sources: [], manifests: [], frameworkConfigs: [], languageConfigs: [], pnpmWorkspace: false,
    diagnostics: [], excluded: [...defaults].map(name => `**/${name}/**`).concat(options.exclude ?? [])
  };
  const match = (patterns: string[]) => patterns.length ? picomatch(patterns, { dot: true }) : () => false;
  const exclude = match(options.exclude ?? []);
  const include = match(options.include ?? []);
  const assetInclude = match(options.assets?.include ?? ['**/*']);
  const assetExclude = match(options.assets?.exclude ?? []);
  const selected = options.assets?.extensions?.map(value => value.toLowerCase().replace(/^\./u, ''));
  const skip = (key: string) => {
    const parts = key.split('/');
    return parts.some(part => hard.has(part) || /^\.env(?:\.|$)/u.test(part)) ||
      /\.(?:key|pem|p12|pfx)$/iu.test(key) || exclude(key) ||
      (parts.some(part => defaults.has(part)) && !include(key));
  };

  const inspect = async (key: string) => {
    signal?.throwIfAborted();
    if (skip(key)) return;
    try {
      const info = await checkedStat(root, key);
      if (!info.isFile()) {
        result.diagnostics.push({ code: 'inventory.non-regular', file: key });
        return;
      }
      const extension = extname(key).slice(1).toLowerCase();
      const kind = extensions.get(extension);
      if ((kind || selected?.includes(extension)) && (!selected || selected.includes(extension)) &&
          assetInclude(key) && !assetExclude(key)) {
        result.assets.push({ id: key, kind: kind ?? 'image', bytes: info.size });
      }
      if (key === 'pnpm-workspace.yaml') result.pnpmWorkspace = true;
      if (/(?:^|\/)package\.json$/u.test(key)) result.manifests.push(key);
      if (/(?:^|\/)(?:vite|next)\.config\.[cm]?[jt]s$/u.test(key)) result.frameworkConfigs.push(key);
      if (/(?:^|\/)(?:ts|js)config\.json$/u.test(key)) result.languageConfigs.push(key);
      if (source.test(key) && !omittedSource.test(key)) result.sources.push(key);
    } catch {
      signal?.throwIfAborted();
      result.diagnostics.push({ code: 'inventory.unreadable', file: key });
    }
  };

  let gitScope = false;
  try {
    gitScope = (await git(root, ['rev-parse', '--is-inside-work-tree'], signal)).toString().trim() === 'true';
  } catch {
    signal?.throwIfAborted();
  }
  if (gitScope) {
    result.mode = 'working-tree';
    try {
      const list = await git(root, ['ls-files', '--cached', '--others', '--exclude-standard', '-z', '--', '.'], signal);
      const conflicts = await git(root, ['ls-files', '--unmerged', '-z', '--', '.'], signal);
      const { paths, invalid } = gitPaths(list);
      if (invalid) result.diagnostics.push({ code: 'inventory.path-encoding' });
      if (conflicts.length) result.diagnostics.push({ code: 'inventory.merge-conflict' });
      for (const key of [...new Set(paths)].sort()) {
        try {
          await inspect(repoPath(key));
        } catch (error) {
          if (!(error instanceof InputError)) throw error;
          result.diagnostics.push({ code: 'inventory.invalid-path' });
        }
      }
    } catch {
      signal?.throwIfAborted();
      result.diagnostics.push({ code: 'inventory.git-failed' });
    }
  } else {
    const pending = ['.'];
    let seen = 0;
    while (pending.length) {
      signal?.throwIfAborted();
      const directory = pending.pop()!;
      const native = inside(root, directory);
      try {
        if (!(await checkedStat(root, directory)).isDirectory()) throw new InputError('Expected directory');
        const entries = await readdir(native, { withFileTypes: true, encoding: 'buffer' });
        if (directory !== '.' && entries.some(entry => entry.name.equals(Buffer.from('.git')))) {
          result.diagnostics.push({ code: 'inventory.nested-repository', file: directory });
          continue;
        }
        seen += entries.length;
        if (seen > 500_000) {
          result.diagnostics.push({ code: 'inventory.file-limit' });
          break;
        }
        for (const entry of entries) {
          let key: string;
          try {
            const name = decoder.decode(entry.name);
            key = repoPath(directory === '.' ? name : `${directory}/${name}`);
          } catch {
            result.diagnostics.push({ code: 'inventory.path-encoding', file: directory });
            continue;
          }
          if (skip(key)) {
            if (!entry.isDirectory() || !options.include?.length ||
                key.split('/').some(part => hard.has(part)) || exclude(key)) continue;
          }
          if (entry.isDirectory()) pending.push(key);
          else await inspect(key);
        }
      } catch {
        signal?.throwIfAborted();
        result.diagnostics.push({ code: 'inventory.unreadable', file: directory });
      }
    }
  }
  result.assets.sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  result.sources.sort();
  result.manifests.sort();
  result.frameworkConfigs.sort();
  result.languageConfigs.sort();
  result.diagnostics.sort((a, b) => {
    const left = (a.file ?? '') + a.code;
    const right = (b.file ?? '') + b.code;
    return left < right ? -1 : left > right ? 1 : 0;
  });
  return result;
}
