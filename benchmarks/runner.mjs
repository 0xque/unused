import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { arch, cpus, platform, tmpdir, totalmem } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { scan } from '../dist/index.js';

const root = await mkdtemp(join(tmpdir(), 'unused-benchmark-'));
const runs = Number(process.argv[2] ?? 5);
if (!Number.isInteger(runs) || runs < 1 || runs > 30) throw new Error('Expected 1–30 runs');
try {
  await mkdir(join(root, 'sources'));
  await mkdir(join(root, 'assets'));
  for (let offset = 0; offset < 10000; offset += 100) {
    await Promise.all(Array.from({ length: 100 }, (_, index) => {
      const i = index + offset;
      return writeFile(join(root, 'sources', `source-${i}.ts`),
        i < 800 ? `import asset from "../assets/asset-${i}.png"; export default asset;\n` : 'export const value = 1;\n');
    }));
  }
  for (let offset = 0; offset < 1000; offset += 100) {
    await Promise.all(Array.from({ length: 100 }, (_, index) => {
      const i = index + offset;
      return writeFile(join(root, 'assets', `asset-${i}.png`), `asset ${i}`);
    }));
  }
  const durationsMs = [];
  const phasesMs = [];
  let counts;
  for (let run = 0; run < runs; run++) {
    const start = performance.now();
    const phaseMs = {};
    const report = await scan({ root, duplicates: false, onPhaseTiming: (phase, ms) => { phaseMs[phase] = Math.round(ms); } });
    phasesMs.push(phaseMs);
    durationsMs.push(Math.round(performance.now() - start));
    if (!report.complete || report.counts.candidate !== 200 || report.counts.referenced !== 800) {
      throw new Error('Synthetic ground truth did not match');
    }
    counts = report.counts;
  }
  const ordered = [...durationsMs].sort((a, b) => a - b);
  console.log(JSON.stringify({
    sourceFiles: 10000, assetFiles: 1000, node: process.version, platform: platform(), architecture: arch(),
    cpu: cpus()[0]?.model, logicalCpus: cpus().length, memoryBytes: totalmem(),
    durationsMs, phasesMs, medianMs: (ordered[Math.floor((runs - 1) / 2)] + ordered[Math.floor(runs / 2)]) / 2, p95Ms: ordered[Math.ceil(runs * 0.95) - 1],
    processPeakRssKiB: process.resourceUsage().maxRSS, counts
  }, null, 2));
} finally {
  await rm(root, { recursive: true, force: true });
}
