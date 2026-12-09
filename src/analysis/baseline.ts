import { createHash, randomUUID } from 'node:crypto';
import { link, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { posix } from 'node:path';
import { z } from 'zod';
import { checkedStat, InputError, inside, repoPath } from '../core/paths.js';
import type { scan } from '../core/engine.js';

const digest = z.string().regex(/^[0-9a-f]{64}$/u);
export const baselineSchema = z.strictObject({
  schemaVersion: z.literal(1),
  toolVersion: z.literal('0.1.0'),
  scopeFingerprint: digest,
  createdAt: z.iso.datetime(),
  candidates: z.array(z.string().startsWith('candidate:')),
  duplicates: z.array(z.string().regex(/^duplicate:[0-9a-f]{64}$/u))
});
type Report = Awaited<ReturnType<typeof scan>>;

export function findings(report: Report) {
  return {
    candidates: report.assets.filter(result => result.status === 'candidate')
      .map(result => 'candidate:' + result.asset.id),
    duplicates: report.duplicateGroups.map(group => 'duplicate:' +
      createHash('sha256').update(JSON.stringify([group.digest, group.members])).digest('hex')).sort()
  };
}

export async function readBaseline(root: string, path: string) {
  try {
    const key = repoPath(path);
    const info = await checkedStat(root, key);
    if (!info.isFile() || info.size > 16 * 1024 * 1024) throw new Error();
    const data: unknown = JSON.parse(await readFile(inside(root, key), 'utf8'));
    return baselineSchema.parse(data);
  } catch {
    throw new InputError('Invalid or unreadable baseline');
  }
}

export async function writeBaseline(root: string, path: string, report: Report, force: boolean) {
  const key = repoPath(path);
  if (key === '.' || key.split('/').some(part => part === '.git' || part === 'node_modules' || /^\.env(?:\.|$)/u.test(part))) {
    throw new InputError('Expected a baseline file path in the project');
  }
  const parent = posix.dirname(key);
  if (!(await checkedStat(root, parent)).isDirectory()) throw new InputError('Invalid baseline output directory');
  try {
    const existing = await checkedStat(root, key);
    if (!force || !existing.isFile()) throw new InputError('Baseline output already exists');
    await readBaseline(root, key);
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error;
  }
  const baseline = baselineSchema.parse({
    schemaVersion: 1, toolVersion: report.toolVersion, scopeFingerprint: report.scopeFingerprint,
    createdAt: new Date().toISOString(), ...findings(report)
  });
  const destination = inside(root, key);
  const temporary = inside(root, posix.join(parent, `.unused-baseline-${randomUUID()}.tmp`));
  await writeFile(temporary, JSON.stringify(baseline, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  try {
    if (force) await rename(temporary, destination);
    else await link(temporary, destination);
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'EEXIST') {
      throw new InputError('Baseline output already exists');
    }
    throw error;
  } finally {
    await unlink(temporary).catch(error => {
      if (error.code !== 'ENOENT') throw error;
    });
  }
  return baseline;
}
