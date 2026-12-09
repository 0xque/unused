import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';
import { loadConfig } from '../../src/core/config.js';
import { inventory } from '../../src/core/inventory.js';
import { discoverWorkspaces } from '../../src/core/workspace.js';

test('discovers the demo assets and Vite public directory without app dependencies', async () => {
  const root = fileURLToPath(new URL('../fixtures/vite-demo', import.meta.url));
  const files = await inventory(root);
  expect(files.assets.map(asset => asset.id)).toEqual([
    'public/avatars/12.svg', 'public/logo.svg', 'public/share-card.svg',
    'src/assets/logo-copy.svg', 'src/assets/logo.svg', 'src/assets/old.svg'
  ]);
  expect(files.diagnostics).toEqual([]);
  expect(await discoverWorkspaces(root, await loadConfig(root), files)).toEqual([{
    root: '.', adapter: 'vite', publicRoots: [{ directory: 'public', urlPrefix: '/' }],
    aliases: {}, closedWorldPublic: [], unknownConfiguration: false, published: [], tsPaths: { entries: {}, incomplete: false }
  }]);
});

test('rejects ambiguous and escaping config and reports symbolic links', async () => {
  const root = await mkdtemp(join(tmpdir(), 'unused-inventory-'));
  try {
    await mkdir(join(root, 'src'));
    await writeFile(join(root, 'src', 'Photo.PNG'), 'image');
    if (process.platform !== 'win32') {
      await symlink(tmpdir(), join(root, 'src', 'linked'));
    }
    await writeFile(join(root, 'unused.config.json'), '{}');
    await writeFile(join(root, 'unused.config.jsonc'), '{}');
    await expect(loadConfig(root)).rejects.toThrow('Both default configuration files exist');
    await expect(loadConfig(root, '../unused.config.json')).rejects.toThrow('relative');
    const files = await inventory(root);
    expect(files.assets).toEqual([{ id: 'src/Photo.PNG', kind: 'image', bytes: 5 }]);
    expect(files.diagnostics).toEqual(process.platform === 'win32' ? [] : [
      { code: 'inventory.unreadable', file: 'src/linked' }
    ]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('Git mode includes tracked ignored files and excludes ignored untracked files', async () => {
  const { spawn } = await import('node:child_process');
  const { once } = await import('node:events');
  const root = await mkdtemp(join(tmpdir(), 'unused-git-'));
  async function git(...args: string[]) {
    const child = spawn('git', args, { cwd: root, stdio: 'ignore', windowsHide: true });
    const [code] = await once(child, 'close');
    expect(code).toBe(0);
  }
  try {
    await git('init', '--quiet');
    await writeFile(join(root, '.gitignore'), '*.png\n');
    await writeFile(join(root, 'tracked.png'), 'tracked');
    await writeFile(join(root, 'ignored.png'), 'ignored');
    await writeFile(join(root, 'untracked.svg'), 'untracked');
    await git('add', '-f', '--', 'tracked.png');
    const files = await inventory(root);
    expect(files.mode).toBe('working-tree');
    expect(files.assets.map(asset => asset.id)).toEqual(['tracked.png', 'untracked.svg']);
    expect(files.diagnostics).toEqual([]);
    await writeFile(join(root, 'deleted.ts'), 'import "./tracked.png";');
    await git('add', '--', 'deleted.ts');
    await rm(join(root, 'deleted.ts'));
    const { scan } = await import('../../src/core/engine.js');
    const missing = await scan({ root });
    expect(missing.complete).toBe(false);
    expect(missing.diagnostics).toEqual([{ code: 'inventory.unreadable', file: 'deleted.ts' }]);
    expect(missing.assets.every(asset => asset.status === 'uncertain')).toBe(true);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('rejects duplicate JSONC keys and observes include and exclude boundaries', async () => {
  const root = await mkdtemp(join(tmpdir(), 'unused-config-'));
  try {
    await mkdir(join(root, 'dist'));
    await mkdir(join(root, 'vendor'));
    await writeFile(join(root, 'dist', 'allowed.svg'), '<svg/>');
    await writeFile(join(root, 'vendor', 'excluded.svg'), '<svg/>');
    await writeFile(join(root, 'unused.config.jsonc'), '{"duplicates":true,"duplicates":false}');
    await expect(loadConfig(root)).rejects.toThrow('duplicate object key');
    await writeFile(join(root, 'unused.config.jsonc'), '{ // Comment\n "include":["dist/**"], "exclude":["vendor/**"], }');
    const files = await inventory(root, await loadConfig(root));
    expect(files.assets.map(asset => asset.id)).toEqual(['dist/allowed.svg']);
    expect(files.sources).toEqual(['dist/allowed.svg']);
    expect(files.excluded).toContain('vendor/**');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
