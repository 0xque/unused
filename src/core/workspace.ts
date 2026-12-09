import { readFile } from 'node:fs/promises';
import { posix } from 'node:path';
import picomatch from 'picomatch';
import { z } from 'zod';
import type { Config } from './config.js';
import type { Inventory } from './inventory.js';
import { readTypeScriptPaths } from '../resolver/typescript-paths.js';
import type { TypeScriptPaths } from '../resolver/typescript-paths.js';
import { readViteMapping } from './vite-config.js';
import { hasDefaultNextAssetMapping } from './next-config.js';
import { checkedStat, inside, InputError, repoPath } from './paths.js';

type WorkspaceConfig = NonNullable<Config['workspaces']>[number];
export interface Workspace {
  root: string;
  adapter: NonNullable<WorkspaceConfig['adapter']>;
  publicRoots: { directory: string; urlPrefix: string }[];
  aliases: Record<string, string>;
  closedWorldPublic: string[];
  unknownConfiguration: boolean;
  published: string[];
  tsPaths: TypeScriptPaths;
}

const manifestSchema = z.object({
  dependencies: z.record(z.string(), z.unknown()).optional(),
  devDependencies: z.record(z.string(), z.unknown()).optional(),
  private: z.boolean().optional(),
  files: z.array(z.string()).optional(),
  exports: z.unknown().optional(),
  workspaces: z.union([
    z.array(z.string()),
    z.object({ packages: z.array(z.string()) })
  ]).optional()
});
type Manifest = z.infer<typeof manifestSchema>;

function packageExposure(manifest?: Manifest): string[] {
  if (!manifest || manifest.private === true) return [];
  const paths = [...manifest.files ?? []];
  const pending = [manifest.exports];
  while (pending.length && paths.length < 256) {
    const target = pending.pop();
    if (typeof target === 'string') {
      if (target.startsWith('./')) paths.push(target);
    } else if (target && typeof target === 'object') {
      for (const value of Object.values(target) as unknown[]) pending.push(value);
    }
  }
  return paths.slice(0, 256).flatMap(path => {
    if (/[!{}()[\]]/u.test(path)) return [];
    try {
      return [repoPath(path)];
    } catch {
      return [];
    }
  });
}

export function contains(root: string, key: string) {
  return root === '.' || key === root || key.startsWith(root + '/');
}

export function workspaceFor(workspaces: Workspace[], key: string): Workspace {
  return workspaces.find(workspace => contains(workspace.root, key)) ?? workspaces[workspaces.length - 1]!;
}

export async function discoverWorkspaces(root: string, config: Config, inventory: Inventory) {
  if (inventory.pnpmWorkspace && !config.workspaces) {
    inventory.diagnostics.push({ code: 'workspace.pnpm-explicit-roots', file: 'pnpm-workspace.yaml' });
  }
  const manifests = new Map<string, Manifest>();
  for (const file of inventory.manifests) {
    try {
      const info = await checkedStat(root, file);
      if (!info.isFile() || info.size > config.limits.maxSourceBytes) throw new Error();
      const input: unknown = JSON.parse(await readFile(inside(root, file), 'utf8'));
      manifests.set(posix.dirname(file), manifestSchema.parse(input));
    } catch {
      inventory.diagnostics.push({ code: 'workspace.invalid-manifest', file });
    }
  }
  const declaration = manifests.get('.')?.workspaces;
  const declared = Array.isArray(declaration) ? declaration : declaration?.packages ?? [];
  const usable = declared.filter(pattern => {
    try {
      return pattern.length <= 512 && !/[!{}()[\]]/u.test(pattern) && repoPath(pattern) === pattern.replace(/^\.\//u, '');
    } catch {
      return false;
    }
  });
  if (!config.workspaces && (usable.length !== declared.length || usable.length > 256)) {
    inventory.diagnostics.push({ code: 'workspace.unsupported-pattern', file: 'package.json' });
  }
  const workspacePattern = usable.length ? picomatch(usable.slice(0, 256), { dot: true }) : () => false;
  const entries: WorkspaceConfig[] = config.workspaces ? [...config.workspaces] : [
    { root: '.' },
    ...[...manifests.keys()].filter(key => key !== '.' && workspacePattern(key)).map(key => ({ root: key }))
  ];
  if (config.workspaces && !entries.some(entry => repoPath(entry.root) === '.')) entries.push({ root: '.', adapter: 'generic' });

  const workspaces: Workspace[] = [];
  for (const entry of entries) {
    const key = repoPath(entry.root);
    if (!(await checkedStat(root, key)).isDirectory()) throw new InputError('Workspace root must be a directory');
    const manifest = manifests.get(key);
    const dependencies = { ...manifest?.dependencies, ...manifest?.devDependencies };
    const adapter = entry.adapter ?? (Object.hasOwn(dependencies, 'next') ? 'next' :
      Object.hasOwn(dependencies, 'vite') ? 'vite' : 'generic');
    const custom = inventory.frameworkConfigs.find(path => posix.dirname(path) === key &&
      posix.basename(path).startsWith(adapter + '.config.'));
    let unknownConfiguration = !!custom && (entry.publicRoots === undefined || entry.aliases === undefined);
    let inferredPublicRoots: Workspace['publicRoots'] | undefined;
    if (custom && unknownConfiguration) {
      try {
        const info = await checkedStat(root, custom);
        if (info.isFile() && info.size <= config.limits.maxSourceBytes) {
          const text = await readFile(inside(root, custom), 'utf8');
          if (adapter === 'next') {
            unknownConfiguration = !hasDefaultNextAssetMapping(custom, text);
          } else if (adapter === 'vite') {
            const mapping = readViteMapping(custom, text);
            inferredPublicRoots = mapping?.publicRoots;
            const additionalPathConfigs = mapping?.usesTypeScriptPaths && entry.aliases === undefined &&
              inventory.languageConfigs.some(file => contains(key, file) && file !== posix.join(key, 'tsconfig.json'));
            unknownConfiguration = mapping === undefined || !!additionalPathConfigs;
          }
        }
      } catch {
        // A missing or unreadable framework configuration leaves coverage unknown.
      }
    }
    if (unknownConfiguration) inventory.diagnostics.push({ code: 'workspace.custom-config', file: custom });
    const publicRoots = (entry.publicRoots ?? inferredPublicRoots ?? (adapter === 'generic' ? [] : [
      { directory: 'public', urlPrefix: '/' }
    ])).map(mapping => ({ ...mapping, directory: posix.join(key, repoPath(mapping.directory)) }));
    const tsPaths = entry.aliases !== undefined ? { entries: {}, incomplete: false } :
      await readTypeScriptPaths(root, key, config.limits.maxSourceBytes);
    if (tsPaths.incomplete) inventory.diagnostics.push({ code: 'workspace.tsconfig-coverage', file: posix.join(key, 'tsconfig.json') });
    workspaces.push({
      root: key, adapter, publicRoots,
      aliases: entry.aliases ?? {},
      closedWorldPublic: entry.closedWorldPublic ?? [],
      unknownConfiguration, published: packageExposure(manifest), tsPaths
    });
  }
  return workspaces.sort((a, b) => b.root.split('/').length - a.root.split('/').length ||
    (a.root === '.' ? 1 : b.root === '.' ? -1 : a.root < b.root ? -1 : a.root > b.root ? 1 : 0));
}
