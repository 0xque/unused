import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';

const cli = fileURLToPath(new URL('../../dist/cli.js', import.meta.url));

async function snapshot(root: string) {
  const files = await readdir(root, { recursive: true, withFileTypes: true });
  return Object.fromEntries(await Promise.all(files.filter(entry => entry.isFile()).map(async entry => {
    const path = join(entry.parentPath, entry.name);
    return [relative(root, path), (await readFile(path)).toString('base64')];
  })));
}

test('scan leaves tracked bytes, the Git index, and untracked files unchanged', async () => {
  const root = await mkdtemp(join(tmpdir(), 'unused-readonly-'));
  try {
    const git = (...args: string[]) => execFileSync('git', ['-C', root, ...args], {
      env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' }
    });
    git('init', '--quiet');
    await mkdir(join(root, 'src'));
    await writeFile(join(root, 'src/logo.svg'), '<svg/>');
    await writeFile(join(root, 'src/app.ts'), 'import "./logo.svg";');
    git('add', 'src/logo.svg', 'src/app.ts');
    await writeFile(join(root, 'untracked.svg'), '<svg/>');
    const statusBefore = git('status', '--porcelain=v1', '--untracked-files=all', '-z');
    const before = await snapshot(root);
    const stdout = execFileSync(process.execPath, [cli, 'scan', '--root', root, '--format', 'json'], { encoding: 'utf8' });
    expect(JSON.parse(stdout)).toMatchObject({
      complete: true, scope: { mode: 'working-tree' },
      counts: { assets: 2, referenced: 1, candidate: 1 }
    });
    expect(git('status', '--porcelain=v1', '--untracked-files=all', '-z')).toEqual(statusBefore);
    expect(await snapshot(root)).toEqual(before);

    await rm(join(root, 'src/app.ts'));
    const missingBefore = await snapshot(root);
    try {
      execFileSync(process.execPath, [cli, 'scan', '--root', root, '--format', 'json'], {
        encoding: 'utf8', stdio: 'pipe'
      });
      throw new Error('Scan accepted a missing tracked source');
    } catch (error) {
      expect(error).toMatchObject({ status: 3, stderr: expect.stringContaining('inventory.unreadable') });
      if (!(error instanceof Error) || !('stdout' in error) || typeof error.stdout !== 'string') throw error;
      expect(JSON.parse(error.stdout)).toMatchObject({
        complete: false, counts: { candidate: 0, uncertain: 2 },
        diagnostics: [{ code: 'inventory.unreadable', file: 'src/app.ts' }]
      });
    }
    expect(await snapshot(root)).toEqual(missingBefore);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('a missing explicit scan root returns invalid input status without a JSON report', async () => {
  const root = await mkdtemp(join(tmpdir(), 'unused-invalid-root-'));
  try {
    expect(() => execFileSync(process.execPath, [cli, 'scan', '--root', join(root, 'missing'), '--format', 'json'], {
      encoding: 'utf8', stdio: 'pipe'
    })).toThrow(expect.objectContaining({
      status: 2,
      stdout: '',
      stderr: expect.stringContaining('Scan root must be an existing directory')
    }));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test.skipIf(process.platform === 'win32')('scan never invokes the repository Git fsmonitor hook', async () => {
  const root = await mkdtemp(join(tmpdir(), 'unused-fsmonitor-'));
  try {
    const git = (...args: string[]) => execFileSync('git', ['-C', root, ...args]);
    const hook = join(root, 'monitor.sh');
    const marker = join(root, 'monitor-invocation');
    await writeFile(join(root, 'icon.svg'), '<svg/>');
    await writeFile(hook, "#!/bin/sh\nprintf used > monitor-invocation\nprintf 'token\\000'\n", { mode: 0o700 });
    git('init', '--quiet');
    git('add', 'icon.svg');
    git('config', 'core.fsmonitor', hook);

    git('ls-files', '--cached', '--others', '--exclude-standard', '-z');
    expect(await readFile(marker, 'utf8')).toBe('used');
    await rm(marker);

    const stdout = execFileSync(process.execPath, [cli, 'scan', '--root', root, '--format', 'json'], { encoding: 'utf8' });
    expect(JSON.parse(stdout)).toMatchObject({ complete: true, scope: { mode: 'working-tree' } });
    await expect(readFile(marker)).rejects.toMatchObject({ code: 'ENOENT' });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
