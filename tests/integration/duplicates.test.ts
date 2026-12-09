import { writeFileSync } from 'node:fs';
import { mkdtemp, rm, writeFile, link } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, vi } from 'vitest';
import { findDuplicates } from '../../src/analysis/duplicates.js';

const hashHooks = vi.hoisted(() => ({ update: () => {} }));

vi.mock('node:crypto', async importOriginal => {
  const actual = await importOriginal<typeof import('node:crypto')>();
  return { ...actual, createHash: () => ({ update: () => hashHooks.update(), digest: () => 'f'.repeat(64) }) };
});

test('byte verification splits equal-size hash collisions and identifies hardlinks', async () => {
  const root = await mkdtemp(join(tmpdir(), 'unused-duplicates-'));
  try {
    await writeFile(join(root, 'a.png'), 'abc');
    await writeFile(join(root, 'b.png'), 'def');
    await writeFile(join(root, 'c.png'), 'abc');
    await link(join(root, 'a.png'), join(root, 'd.png'));
    const files = ['a.png', 'b.png', 'c.png', 'd.png'].map(id => ({ id, kind: 'image' as const, bytes: 3 }));
    const result = await findDuplicates(root, files, 2);
    expect(result.diagnostics).toEqual([]);
    expect(result.groups).toMatchObject([{
      digest: 'f'.repeat(64), members: ['a.png', 'c.png', 'd.png'], bytesEach: 3,
      redundantContentBytes: 6
    }]);
    if (process.platform !== 'win32') expect(result.groups[0]?.hardlinkedMembers).toEqual(['a.png', 'd.png']);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});


test('discards an asset modified during hashing', async () => {
  const root = await mkdtemp(join(tmpdir(), 'unused-mutating-'));
  try {
    await writeFile(join(root, 'a.png'), 'abc');
    await writeFile(join(root, 'b.png'), 'abc');
    hashHooks.update = () => {
      hashHooks.update = () => {};
      writeFileSync(join(root, 'a.png'), 'changed');
    };
    const files = ['a.png', 'b.png'].map(id => ({ id, kind: 'image' as const, bytes: 3 }));
    const result = await findDuplicates(root, files, 1);
    expect(result.groups).toEqual([]);
    expect(result.diagnostics).toEqual([{ code: 'duplicate.read', file: 'a.png' }]);
  } finally {
    hashHooks.update = () => {};
    await rm(root, { recursive: true, force: true });
  }
});

test('observes cancellation during a multi-chunk read', async () => {
  const root = await mkdtemp(join(tmpdir(), 'unused-cancel-'));
  const abort = new AbortController();
  try {
    const data = Buffer.alloc(128 * 1024);
    await writeFile(join(root, 'a.png'), data);
    await writeFile(join(root, 'b.png'), data);
    hashHooks.update = () => abort.abort();
    const files = ['a.png', 'b.png'].map(id => ({ id, kind: 'image' as const, bytes: data.length }));
    await expect(findDuplicates(root, files, 1, abort.signal)).rejects.toMatchObject({ name: 'AbortError' });
  } finally {
    hashHooks.update = () => {};
    await rm(root, { recursive: true, force: true });
  }
});
