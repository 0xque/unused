import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, mkdir, open, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';

const temp = await mkdtemp(join(tmpdir(), 'unused-pack-'));
const npm = process.env.npm_execpath;
assert.ok(npm, 'Run through npm run test:pack');
async function run(args, cwd) {
  const outputPath = join(temp, 'stdout');
  const output = await open(outputPath, 'w');
  try {
    const child = spawn(process.execPath, args, { cwd, stdio: ['ignore', output.fd, 'inherit'] });
    const [code] = await once(child, 'close');
    assert.equal(code, 0);
    return readFile(outputPath, 'utf8');
  } finally {
    await output.close();
  }
}
try {
  const packed = JSON.parse(await run([npm, 'pack', '--json', '--pack-destination', temp], process.cwd()));
  const archive = Array.isArray(packed) ? packed[0] : packed['@0xque/unused'];
  assert.ok(archive?.filename);
  const paths = archive.files.map(file => file.path);
  for (const required of ['dist/cli.js', 'dist/index.js', 'schema/report.schema.json', 'schema/unused.schema.json', 'LICENSE']) {
    assert.ok(paths.includes(required), `Package must include ${required}`);
  }
  for (const path of paths) {
    assert.match(path, /^(?:(?:dist|docs)\/[^\r\n]+|schema\/(?:report|unused)\.schema\.json|README\.md|LICENSE|package\.json)$/u);
    assert.doesNotMatch(path, /(?:^|\/)(?:\.[^/]*|[^/]+\.(?:pem|key|p12))(?:\/|$)/iu);
  }
  const install = join(temp, 'install');
  const target = join(temp, 'target');
  await mkdir(install);
  await mkdir(join(target, 'assets'), { recursive: true });
  await writeFile(join(target, 'assets', 'unused.png'), 'asset');
  await run([npm, 'install', '--ignore-scripts', '--no-audit', '--no-fund', join(temp, archive.filename)], install);
  const executable = [npm, 'exec', '--offline', '--', 'unused'];
  const report = JSON.parse(await run([...executable, 'scan', '--root', target, '--format', 'json'], install));
  for (const command of [[], ['scan'], ['why'], ['duplicates'], ['check'], ['baseline'], ['baseline', 'create'], ['baseline', 'show']]) {
    const help = await run([...executable, ...command, '--help'], install);
    assert.match(help, /Usage: unused/u);
  }
  assert.equal(report.complete, true);
  assert.equal(report.assets[0].asset.id, 'assets/unused.png');
  const why = JSON.parse(await run([...executable, 'why', join('assets', 'unused.png'), '--root', target, '--format', 'json'], install));
  assert.equal(why.asset.id, 'assets/unused.png');
  assert.equal(report.assets[0].status, 'candidate');
} finally {
  await rm(temp, { recursive: true, force: true });
}
