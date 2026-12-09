import { readFile } from 'node:fs/promises';
import { posix } from 'node:path';
import { parse } from 'jsonc-parser';
import type { ParseError } from 'jsonc-parser';
import { z } from 'zod';
import { checkedStat, inside } from '../core/paths.js';

const compilerOptions = z.object({
  baseUrl: z.string().optional(),
  paths: z.record(z.string(), z.array(z.string())).optional()
});
const tsconfig = z.object({
  extends: z.union([z.string(), z.array(z.string())]).optional(),
  compilerOptions: compilerOptions.optional(),
  references: z.array(z.object({ path: z.string() })).optional()
});
export interface TypeScriptPaths {
  base?: string;
  entries: Record<string, string[]>;
  incomplete: boolean;
}

function localPath(directory: string, value: string): string | undefined {
  if (value.startsWith('/') || /[\\:\u0000]/u.test(value)) return undefined;
  const path = posix.join(directory, value);
  return path === '..' || path.startsWith('../') ? undefined : path;
}

export async function readTypeScriptPaths(root: string, workspace: string, maxBytes: number): Promise<TypeScriptPaths> {
  const seen = new Set<string>();
  async function visit(file: string, optional = false): Promise<TypeScriptPaths> {
    if (seen.has(file) || seen.size >= 16) return { entries: {}, incomplete: true };
    seen.add(file);
    let text: string;
    try {
      const stat = await checkedStat(root, file);
      if (!stat.isFile() || stat.size > maxBytes) return { entries: {}, incomplete: true };
      text = await readFile(inside(root, file), 'utf8');
    } catch (error) {
      const absent = error instanceof Error && 'code' in error && error.code === 'ENOENT';
      return { entries: {}, incomplete: !(optional && absent) };
    }
    const errors: ParseError[] = [];
    const value = tsconfig.safeParse(parse(text, errors, { allowTrailingComma: true }) as unknown);
    if (errors.length || !value.success) return { entries: {}, incomplete: true };

    let inherited: TypeScriptPaths = { entries: {}, incomplete: false };
    const parents = value.data.extends;
    const directory = posix.dirname(file);
    for (const parent of typeof parents === 'string' ? [parents] : parents ?? []) {
      const key = parent.startsWith('.') ? localPath(directory, parent) : undefined;
      if (!key || key.split('/').some(part => part === '.git' || part === 'node_modules' || part.startsWith('.env'))) {
        inherited.incomplete = true;
        continue;
      }
      const resolved = extnameOrJson(key);
      const mapping = await visit(resolved);
      inherited = { ...mapping, incomplete: inherited.incomplete || mapping.incomplete };
    }
    const options = value.data.compilerOptions;
    const base = options?.baseUrl === undefined ? inherited.base : localPath(directory, options.baseUrl);
    let incomplete = inherited.incomplete || !!value.data.references?.length || (options?.baseUrl !== undefined && base === undefined);
    if (!options?.paths) return { ...inherited, base, incomplete };
    const entries: Record<string, string[]> = Object.create(null) as Record<string, string[]>;
    for (const [alias, targets] of Object.entries(options.paths)) {
      const valid = targets.map(target => localPath(base ?? directory, target)).filter(target => target !== undefined);
      if (valid.length !== targets.length || alias.split('*').length > 2) incomplete = true;
      entries[alias] = valid;
    }
    return { base, entries, incomplete };
  }
  return visit(posix.join(workspace, 'tsconfig.json'), true);
}

function extnameOrJson(key: string) {
  return key.endsWith('.json') || key.endsWith('.jsonc') ? key : key + '.json';
}
