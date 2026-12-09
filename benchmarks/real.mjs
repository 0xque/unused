import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { scan } from '../dist/index.js';
import { readReviewWorksheet, scoreObservations } from './scoring.mjs';

const directory = process.argv[2];
if (!directory) throw new Error('Pass the directory of pinned checkouts');
const manifest = JSON.parse(await readFile(new URL('./manifest.json', import.meta.url), 'utf8'));
const observations = [];
const labelsPath = process.argv[3];
const labelText = labelsPath ? await readFile(labelsPath, 'utf8') : '{}';
const labels = labelsPath?.endsWith('.tsv') ? readReviewWorksheet(labelText, manifest.repositories) : JSON.parse(labelText);
if (!labels || typeof labels !== 'object' || Array.isArray(labels)) {
  throw new Error('Expected benchmark labels organized by repository');
}
const corpus = new Set(manifest.repositories.map(entry => entry.repo));
for (const repository of Object.keys(labels)) {
  if (!corpus.has(repository)) throw new Error(`Unknown reviewed repository ${repository}`);
}
const projects = [];
for (const entry of manifest.repositories) {
  const checkout = resolve(directory, entry.repo.replace('/', '--'));
  const git = (...args) => execFileSync('git', ['-c', 'core.fsmonitor=false', ...args], {
    cwd: checkout, encoding: 'utf8', env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' }
  });
  if (git('rev-parse', 'HEAD').trim() !== entry.commit ||
      git('status', '--porcelain', '--untracked-files=all').length) {
    throw new Error(`Expected clean pinned checkout for ${entry.repo}`);
  }
  const root = resolve(checkout, entry.scope);
  const start = performance.now();
  const phaseMs = {};
  const report = await scan({ root, duplicates: false, onPhaseTiming: (phase, ms) => { phaseMs[phase] = Math.round(ms); } });
  if (report.scope.mode !== 'working-tree') throw new Error(`Expected Git inventory for ${entry.repo}`);
  if (labelsPath) {
    const reviewed = labels[entry.repo] ?? {};
    if (!reviewed || typeof reviewed !== 'object' || Array.isArray(reviewed)) {
      throw new Error(`Expected a path-to-label object for ${entry.repo}`);
    }
    projects.push({ repo: entry.repo, report, labels: reviewed });
  }
  observations.push({
    ...entry,
    durationMs: Math.round(performance.now() - start),
    phaseMs,
    complete: report.complete,
    counts: report.counts,
    diagnostics: Object.fromEntries([...new Set(report.diagnostics.map(item => item.code))].sort()
      .map(code => [code, report.diagnostics.filter(item => item.code === code).length]))
  });
}
const durations = observations.map(entry => entry.durationMs).sort((a, b) => a - b);
const tally = observations.reduce((total, entry) => ({
  assets: total.assets + entry.counts.assets,
  complete: total.complete + Number(entry.complete),
  uncertain: total.uncertain + entry.counts.uncertain,
  candidates: total.candidates + entry.counts.candidate
}), { assets: 0, complete: 0, uncertain: 0, candidates: 0 });
console.log(JSON.stringify({
  node: process.version, platform: process.platform,
  medianMs: (durations[Math.floor((durations.length - 1) / 2)] + durations[Math.floor(durations.length / 2)]) / 2,
  p95Ms: durations[Math.ceil(durations.length * 0.95) - 1],
  tally,
  uncertainFraction: tally.assets ? tally.uncertain / tally.assets : null,
  reviewed: labelsPath ? scoreObservations(projects) : null,
  processPeakRssKiB: process.resourceUsage().maxRSS, observations
}, null, 2));
