import { readFile } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { parse, visit } from 'jsonc-parser';
import type { ParseError } from 'jsonc-parser';
import { z } from 'zod';
import { checkedStat, InputError, inside, repoPath } from './paths.js';

const safePath = z.string().min(1).max(512).refine(value => {
  try {
    repoPath(value);
    return !isAbsolute(value);
  } catch {
    return false;
  }
}, 'Expected a root-relative path');
const glob = safePath.refine(value => !/[!{}()[\]]/u.test(value), 'Use simple glob patterns');
const globs = z.array(glob).max(256);
const workspace = z.strictObject({
  root: safePath,
  adapter: z.enum(['generic', 'vite', 'next']).optional(),
  publicRoots: z.array(z.strictObject({
    directory: safePath,
    urlPrefix: z.string().regex(/^\/(?:[\w.-]+\/)*$/u)
  })).max(32).optional(),
  aliases: z.record(glob, glob).optional(),
  closedWorldPublic: globs.optional()
});
export const configSchema = z.strictObject({
  $schema: z.string().optional(),
  version: z.literal(1).default(1),
  assets: z.strictObject({
    include: globs.optional(),
    exclude: globs.optional(),
    extensions: z.array(z.string().regex(/^\.?[a-z0-9]+$/iu)).max(128).optional()
  }).optional(),
  include: globs.optional(),
  exclude: globs.optional(),
  keep: z.array(z.strictObject({
    glob,
    reason: z.string().trim().min(1).max(512)
  })).max(256).default([]),
  workspaces: z.array(workspace).min(1).max(256).optional(),
  sharedAssetRoots: z.array(safePath).max(256).default([]),
  customUrlProps: z.array(z.string().min(1).max(128)).max(256).default([]),
  limits: z.strictObject({
    maxSourceBytes: z.number().int().min(1).max(32 * 1024 * 1024).default(2097152),
    concurrency: z.number().int().min(1).max(64).default(8),
    maxPatternMatches: z.number().int().min(1).max(100000).default(10000)
  }).prefault({}),
  duplicates: z.boolean().default(true)
});
export type Config = z.infer<typeof configSchema>;

async function exists(root: string, key: string) {
  try {
    return await checkedStat(root, key);
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return undefined;
    throw error;
  }
}

export async function loadConfig(root: string, explicit?: string): Promise<Config> {
  const defaults = ['unused.config.json', 'unused.config.jsonc'];
  const available = explicit ? [repoPath(explicit)] :
    (await Promise.all(defaults.map(async key => await exists(root, key) ? key : null)))
      .filter(key => key !== null);
  if (available.length > 1) throw new InputError('Both default configuration files exist');
  const key = available[0];
  let input: unknown = {};
  if (key) {
    const info = await exists(root, key);
    if (!info?.isFile() || info.size > 1024 * 1024) throw new InputError('Expected a configuration file under 1 MiB');
    const errors: ParseError[] = [];
    const text = await readFile(inside(root, key), 'utf8');
    const objects: Set<string>[] = [];
    let duplicate = false;
    visit(text, {
      onObjectBegin: () => { objects.push(new Set()); },
      onObjectEnd: () => { objects.pop(); },
      onObjectProperty: property => {
        const scope = objects.at(-1);
        if (scope?.has(property)) duplicate = true;
        scope?.add(property);
      }
    });
    if (duplicate) throw new InputError('Configuration contains a duplicate object key');
    input = parse(text, errors, {
      disallowComments: !key.endsWith('.jsonc'),
      allowTrailingComma: key.endsWith('.jsonc')
    }) as unknown;
    if (errors.length) throw new InputError(`Invalid configuration syntax at offset ${errors[0]?.offset}`);
  }
  const parsed = configSchema.safeParse(input);
  if (!parsed.success) {
    throw new InputError(parsed.error.issues.map(issue =>
      `${issue.path.join('.') || 'config'}: ${issue.message}`).join('\n'));
  }
  const roots = parsed.data.workspaces?.map(entry => repoPath(entry.root)) ?? [];
  if (new Set(roots).size !== roots.length) throw new InputError('Duplicate workspace root');
  for (const workspace of parsed.data.workspaces ?? []) {
    for (const [alias, target] of Object.entries(workspace.aliases ?? {})) {
      const stars = [...alias.matchAll(/\*/gu)].length;
      const targets = [...target.matchAll(/\*/gu)].length;
      if (stars > 1 || targets !== stars || /[?]/u.test(alias + target)) {
        throw new InputError('An alias must use the same single wildcard in its key and target');
      }
    }
  }
  return parsed.data;
}
