import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, open, readdir, readlink, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';

test.skipIf(process.platform !== 'linux')('Ctrl+C during duplicate hashing closes the process with exit 130', async () => {
  const root = await mkdtemp(join(tmpdir(), 'unused-interrupt-'));
  const media = ['a.mp4', 'b.mp4'].map(name => join(root, name));
  const size = 512 * 1024 * 1024;
  try {
    for (const file of media) {
      const handle = await open(file, 'wx');
      await handle.truncate(size);
      await handle.close();
    }
    const cli = fileURLToPath(new URL('../../dist/cli.js', import.meta.url));
    const child = spawn(process.execPath, [cli, 'duplicates', '--root', root], { stdio: 'ignore' });
    const closed = once(child, 'close');
    try {
      const descriptors = `/proc/${child.pid}/fd`;
      const until = Date.now() + 8000;
      let hashing = false;
      while (!hashing && child.exitCode === null && Date.now() < until) {
        const openDescriptors = await readdir(descriptors).catch(() => []);
        const targets = await Promise.all(openDescriptors.map(fd => readlink(join(descriptors, fd)).catch(() => '')));
        hashing = targets.some(target => media.includes(target));
        if (!hashing) await setTimeout(5);
      }
      expect(hashing).toBe(true);
      expect(child.kill('SIGINT')).toBe(true);
      expect(await closed).toEqual([130, null]);
      expect(await Promise.all(media.map(async file => (await stat(file)).size))).toEqual([size, size]);
    } finally {
      if (child.exitCode === null) child.kill('SIGTERM');
      await closed;
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}, 12000);
