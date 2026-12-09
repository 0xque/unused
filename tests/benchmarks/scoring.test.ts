import { expect, test } from 'vitest';
import { readReviewWorksheet, scoreObservations } from '../../benchmarks/scoring.mjs';

const item = (id: string, status: string) => ({ asset: { id }, status });

test('counts misses, abstentions and unknown candidates without overstating precision', () => {
  const result = scoreObservations([
    {
      repo: 'example/complete',
      report: { complete: true, assets: [
        item('true.svg', 'candidate'), item('false.svg', 'candidate'),
        item('unknown.svg', 'candidate'), item('unlabeled.svg', 'candidate'),
        item('missed.svg', 'uncertain')
      ] },
      labels: { 'true.svg': 'unused', 'false.svg': 'retained', 'unknown.svg': 'unknown', 'missed.svg': 'unused' }
    },
    {
      repo: 'example/incomplete',
      report: { complete: false, assets: [item('incomplete.svg', 'uncertain')] },
      labels: { 'incomplete.svg': 'unused' }
    }
  ]);
  expect(result).toMatchObject({
    knownUnused: 2, knownRetained: 1, unknown: 1, unsupportedLabels: 1,
    trueCandidates: 1, falseCandidates: 1, unjudgedCandidates: 2, abstained: 1,
    precision: 0.5, recall: 0.5, scoringGatePassed: false
  });
});

test('checks minimum sample sizes and exact precision and recall thresholds', () => {
  const assets = [
    ...Array.from({ length: 50 }, (_, i) => item(`unused-${i}`, i < 40 ? 'candidate' : 'uncertain')),
    ...Array.from({ length: 100 }, (_, i) => item(`retained-${i}`, i < 2 ? 'candidate' : 'referenced'))
  ];
  const labels = Object.fromEntries(assets.map(({ asset }) => [asset.id, asset.id.split('-')[0]]));
  const project = { repo: 'example/project', report: { complete: true, assets }, labels };
  expect(scoreObservations([project])).toMatchObject({
    judgedCandidates: 42, precision: 40 / 42, recall: 0.8, scoringGatePassed: true
  });
  assets[52]!.status = 'candidate';
  expect(scoreObservations([project]).scoringGatePassed).toBe(false);
});

test('reports undefined precision and zero recall when the scan finds no candidates', () => {
  const project = {
    repo: 'example/project',
    report: { complete: true, assets: [item('missed.svg', 'uncertain')] },
    labels: { 'missed.svg': 'unused' }
  };
  expect(scoreObservations([project])).toMatchObject({
    precision: null, recall: 0, scoringGatePassed: false
  });
});

test('reads a worksheet against the pinned revision and rejects unsupported judgments', () => {
  const repositories = [{ repo: 'example/repo', commit: 'commit-1' }];
  const header = 'repository\tcommit\tasset\tjudgment\tevidence';
  expect(readReviewWorksheet([
    header,
    'example/repo\tcommit-1\t"unused.svg"\tunused\tChecked all package entry points',
    'example/repo\tcommit-1\t"blank.svg"\t\t',
    'example/repo\tcommit-1\t"unknown.svg"\tunknown\t'
  ].join('\n'), repositories)).toEqual({
    'example/repo': { 'unused.svg': 'unused', 'unknown.svg': 'unknown' }
  });
  expect(() => readReviewWorksheet(header + '\nexample/repo\told-commit\t"a.svg"\tunused\tFound by review', repositories))
    .toThrow('Unexpected repository revision');
  expect(() => readReviewWorksheet(header + '\nexample/repo\tcommit-1\t"a.svg"\tunused\t', repositories))
    .toThrow('missing evidence');
});
