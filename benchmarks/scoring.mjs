const judgments = new Set(['unused', 'retained', 'unknown']);

export function scoreObservations(projects) {
  const scores = {
    knownUnused: 0, knownRetained: 0, unknown: 0, unsupportedLabels: 0,
    trueCandidates: 0, falseCandidates: 0, unjudgedCandidates: 0, abstained: 0
  };
  for (const { repo, report, labels } of projects) {
    const assets = new Map(report.assets.map(({ asset, status }) => [asset.id, status]));
    for (const [path, label] of Object.entries(labels)) {
      if (!assets.has(path) || !judgments.has(label)) {
        throw new Error(`Invalid reviewed label for ${repo} ${path}`);
      }
    }
    for (const [path, status] of assets) {
      const label = Object.hasOwn(labels, path) ? labels[path] : undefined;
      if (status === 'candidate' && (!report.complete || label === undefined || label === 'unknown')) {
        scores.unjudgedCandidates++;
      }
      if (label === undefined) continue;
      if (label === 'unknown') {
        scores.unknown++;
        continue;
      }
      if (!report.complete) {
        scores.unsupportedLabels++;
        continue;
      }
      if (label === 'unused') {
        scores.knownUnused++;
        if (status === 'candidate') scores.trueCandidates++;
      } else {
        scores.knownRetained++;
        if (status === 'candidate') scores.falseCandidates++;
      }
      if (status === 'uncertain') scores.abstained++;
    }
  }
  const judgedCandidates = scores.trueCandidates + scores.falseCandidates;
  const precision = judgedCandidates ? scores.trueCandidates / judgedCandidates : null;
  const recall = scores.knownUnused ? scores.trueCandidates / scores.knownUnused : null;
  return {
    ...scores,
    judgedCandidates,
    precision,
    recall,
    scoringGatePassed: scores.knownUnused >= 50 && scores.knownRetained >= 100 &&
      precision !== null && precision >= 0.95 && recall !== null && recall >= 0.80
  };
}

export function readReviewWorksheet(text, repositories) {
  const [header, ...rows] = text.split(/\r?\n/u);
  if (header !== 'repository\tcommit\tasset\tjudgment\tevidence') {
    throw new Error('Expected the asset review worksheet header');
  }
  const revisions = new Map(repositories.map(({ repo, commit }) => [repo, commit]));
  const labels = Object.create(null);
  for (const [index, row] of rows.entries()) {
    if (!row.trim()) continue;
    const [repo, commit, rawPath, label, ...evidence] = row.split('\t');
    if (!revisions.has(repo) || revisions.get(repo) !== commit) {
      throw new Error(`Unexpected repository revision on worksheet row ${index + 2}`);
    }
    if (!label) continue;
    const path = JSON.parse(rawPath);
    if (typeof path !== 'string' || !judgments.has(label) ||
        (label !== 'unknown' && !evidence.join('\t').trim())) {
      throw new Error(`Invalid judgment or missing evidence on worksheet row ${index + 2}`);
    }
    labels[repo] ??= Object.create(null);
    if (Object.hasOwn(labels[repo], path)) throw new Error(`Duplicate worksheet judgment for ${repo} ${path}`);
    labels[repo][path] = label;
  }
  return labels;
}
