import { cp, mkdtemp, open, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { scan } from '../dist/index.js';

const root = await mkdtemp(join(tmpdir(), 'unused-duplicates-'));
const bytesEach = 125_000_000;
const files = 8;
try {
  const original = join(root, 'asset-0.mp4');
  const handle = await open(original, 'wx');
  try {
    await handle.truncate(bytesEach);
  } finally {
    await handle.close();
  }
  for (let i = 1; i < files; i++) await cp(original, join(root, `asset-${i}.mp4`));
  const start = performance.now();
  const phaseMs = {};
  const report = await scan({ root, onPhaseTiming: (phase, ms) => { phaseMs[phase] = Math.round(ms); } });
  if (!report.complete || report.duplicateGroups.length !== 1 || report.duplicateGroups[0].members.length !== files) {
    throw new Error('Expected one byte-identical group containing the entire corpus');
  }
  console.log(JSON.stringify({
    node: process.version,
    logicalCorpusBytes: bytesEach * files,
    sparseZeroFilledCorpus: true,
    durationMs: Math.round(performance.now() - start),
    phaseMs,
    processPeakRssKiB: process.resourceUsage().maxRSS,
    duplicateGroup: report.duplicateGroups[0]
  }, null, 2));
} finally {
  await rm(root, { recursive: true, force: true });
}
