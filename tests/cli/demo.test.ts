import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { cp, mkdtemp, open, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';

const fixture = fileURLToPath(new URL('../fixtures/vite-demo', import.meta.url));
const cli = fileURLToPath(new URL('../../dist/cli.js', import.meta.url));

async function snapshot(root: string) {
  const entries = await readdir(root, { recursive: true, withFileTypes: true });
  return Object.fromEntries(await Promise.all(entries.filter(entry => entry.isFile()).map(async entry => {
    const file = join(entry.parentPath, entry.name);
    return [file.slice(root.length + 1), (await readFile(file)).toString('base64')];
  })));
}

test('published entry point matches the demo labels and supports reviewed findings', async () => {
  const root = await mkdtemp(join(tmpdir(), 'unused-demo-'));
  try {
    await cp(fixture, root, { recursive: true });
    const before = await snapshot(root);
    const runWith = async (environment: NodeJS.ProcessEnv, ...args: string[]) => {
      const output = await open(join(root, 'command-output.tmp'), 'w+');
      try {
        const child = spawn(process.execPath, [cli, ...args, '--root', root, ...(args.includes('--format') ? [] : ['--format', 'json'])],
          { stdio: ['ignore', output.fd, 'inherit'], env: environment });
        const [code] = await once(child, 'close');
        const stdout = await readFile(join(root, 'command-output.tmp'), 'utf8');
        if (code !== 0) throw Object.assign(new Error('CLI exited with a failure'), { code, stdout });
        return stdout;
      } finally {
        await output.close();
        await rm(join(root, 'command-output.tmp'), { force: true });
      }
    };
    const run = (...args: string[]) => runWith(process.env, ...args);
    const expected = JSON.parse(await readFile(new URL('../fixtures/vite-demo.expected.json', import.meta.url), 'utf8'));
    const output = await run('scan');
    const report = JSON.parse(output);
    expect(report.complete).toBe(true);
    expect(Object.fromEntries(report.assets.map((result: { asset: { id: string }; status: string }) =>
      [result.asset.id, result.status]))).toEqual(expected.assets);
    expect(report.duplicateGroups.map((group: { members: string[] }) => group.members)).toEqual(expected.duplicates);
    expect(await run('scan')).toBe(output);
    const why = JSON.parse(await run('why', 'src/assets/logo.svg'));
    expect(why).toMatchObject({ scope: { adapters: { '.': 'vite' } }, sourceFiles: expect.any(Number) });
    expect(why.evidence[0]).toMatchObject({ code: 'js.import', source: { file: 'src/App.tsx', line: 1, column: 18 } });
    expect(JSON.parse(await run('duplicates')).duplicateGroups).toEqual(report.duplicateGroups);
    expect(await snapshot(root)).toEqual(before);

    await run('baseline', 'create', '--out', 'unused.baseline.json');
    expect(JSON.parse(await run('check', '--baseline', 'unused.baseline.json', '--fail-on', 'candidate')).newCandidates).toEqual([]);
    expect(JSON.parse(await run('check', '--baseline', 'unused.baseline.json', '--fail-on', 'duplicate')).newDuplicates).toEqual([]);
    await writeFile(join(root, 'src/assets/logo-new-copy.svg'), await readFile(join(root, 'src/assets/logo.svg')));
    await expect(run('check', '--baseline', 'unused.baseline.json', '--fail-on', 'duplicate'))
      .rejects.toMatchObject({ code: 1 });
    await rm(join(root, 'src/assets/logo-new-copy.svg'));
    await writeFile(join(root, 'src/assets/new.png'), 'image');
    await expect(run('check', '--baseline', 'unused.baseline.json', '--fail-on', 'candidate'))
      .rejects.toMatchObject({ code: 1, stdout: expect.stringContaining('candidate:src/assets/new.png') });

    await expect(run('baseline', 'create', '--out', 'unused.baseline.json'))
      .rejects.toMatchObject({ code: 2 });
    await expect(run('why', '../outside.png')).rejects.toMatchObject({ code: 2 });

    const fallback = JSON.parse(await runWith({ ...process.env, PATH: '' }, 'scan'));
    expect(fallback.scope.mode).toBe('filesystem');
    expect(fallback.counts.assets).toBe(7);
    if (process.platform !== 'win32') {
      await writeFile(join(root, 'src/assets/control-\x1b.png'), 'image');
      const text = await run('scan', '--format', 'text');
      expect(text).not.toContain('\x1b');
      expect(text).toContain('control-\\u{1b}.png');
    }
    await writeFile(join(root, 'unused.config.json'), '{"keep":[{"glob":"src/assets/old.svg","reason":"Reviewed"}]}');
    await expect(run('check', '--baseline', 'unused.baseline.json')).rejects.toMatchObject({ code: 2 });
    await writeFile(join(root, 'src/broken.ts'), 'import ???');
    await expect(run('baseline', 'create', '--out', 'incomplete.json')).rejects.toMatchObject({ code: 3 });
    expect(await snapshot(root)).not.toHaveProperty('incomplete.json');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}, 20000);
