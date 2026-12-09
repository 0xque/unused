import { createHash } from 'node:crypto';
import { open } from 'node:fs/promises';
import { constants } from 'node:fs';
import { extname, posix } from 'node:path';
import { performance } from 'node:perf_hooks';
import picomatch from 'picomatch';
import { loadConfig } from './config.js';
import { inventory, scanRoot } from './inventory.js';
import type { InventoryIssue } from './inventory.js';
import { checkedStat, inside, repoPath } from './paths.js';
import { contains, discoverWorkspaces, workspaceFor } from './workspace.js';
import { extractJavaScript } from '../extractors/javascript.js';
import { extractCss } from '../extractors/css.js';
import { extractHtml } from '../extractors/html.js';
import { extractJson, extractMarkdown } from '../extractors/data.js';
import type { Extraction } from '../extractors/types.js';
import { findDuplicates } from '../analysis/duplicates.js';
import { resolver } from '../resolver/resolve.js';

export type ScanPhase = 'configuration' | 'inventory' | 'workspaces' | 'references' | 'duplicates' | 'classification';

export interface ScanOptions {
  cwd?: string;
  root?: string;
  config?: string;
  duplicates?: boolean;
  baseline?: string;
  onPhaseTiming?: (phase: ScanPhase, milliseconds: number) => void;
}
export interface SourceSpan { file: string; start: number; end: number; line: number; column: number }
export interface Evidence {
  kind: 'resolved' | 'pattern' | 'weak' | 'coverage' | 'policy' | 'convention';
  code: string;
  assetIds: string[];
  source?: SourceSpan;
  explanation: string;
}
export type Usage = 'referenced' | 'protected' | 'uncertain' | 'candidate';

function classify(evidence: Evidence[]): Usage {
  if (evidence.some(item => item.kind === 'resolved')) return 'referenced';
  if (evidence.some(item => item.kind === 'convention' || item.kind === 'policy')) return 'protected';
  return evidence.length ? 'uncertain' : 'candidate';
}

function extractor(file: string, text: string, props: string[]): Extraction {
  const extension = extname(file).toLowerCase();
  if (/^\.[cm]?[jt]sx?$/u.test(extension)) return extractJavaScript(file, text, props);
  if (extension === '.css') return extractCss(text);
  if (/^\.(?:html?|svg)$/u.test(extension)) return extractHtml(text, false, extension === '.svg');
  if (/^\.(?:md|markdown)$/u.test(extension)) return extractMarkdown(text);
  if (/^\.(?:jsonc?|webmanifest)$/u.test(extension)) return extractJson(file, text, props);
  return { references: [], issues: [{ code: 'source.unsupported', offset: 0 }] };
}

async function sourceText(root: string, file: string, maxBytes: number, signal?: AbortSignal) {
  const listed = await checkedStat(root, file);
  if (!listed.isFile() || listed.size > maxBytes) throw new Error('Invalid source size');
  const handle = await open(inside(root, file), constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    signal?.throwIfAborted();
    const before = await handle.stat();
    if (!before.isFile() || before.size !== listed.size || before.ino !== listed.ino || before.dev !== listed.dev) {
      throw new Error('Source changed');
    }
    const bytes = Buffer.alloc(before.size + 1);
    let offset = 0;
    while (offset < bytes.length) {
      signal?.throwIfAborted();
      const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, offset);
      if (bytesRead === 0) break;
      offset += bytesRead;
    }
    const after = await handle.stat();
    if (offset !== before.size || after.mtimeMs !== before.mtimeMs || after.ctimeMs !== before.ctimeMs ||
        after.size !== before.size) throw new Error('Source changed');
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, offset));
  } finally {
    await handle.close();
  }
}

function sourcePositions(file: string, text: string) {
  let starts: number[] | undefined;
  return (start: number, end: number): SourceSpan => {
    if (!starts) {
      starts = [0];
      for (const match of text.matchAll(/\r\n|[\n\r\u2028\u2029]/gu)) {
        starts.push(match.index + match[0].length);
      }
    }
    let low = 0;
    let high = starts.length;
    while (low + 1 < high) {
      const mid = (low + high) >>> 1;
      if (starts[mid]! <= start) low = mid;
      else high = mid;
    }
    return { file, start, end, line: low + 1, column: start - starts[low]! + 1 };
  };
}

function phaseRecorder(options: ScanOptions) {
  let start = performance.now();
  return (phase: ScanPhase) => {
    const end = performance.now();
    options.onPhaseTiming?.(phase, end - start);
    start = performance.now();
  };
}

const conventionalNext = /^(?:src\/)?app\/(?:[^/]+\/)*(?:(?:icon|apple-icon)\d*|opengraph-image\d*|twitter-image\d*|favicon)\.(?:ico|jpg|jpeg|png|svg|gif|webp)$/iu;

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') {
    const entries = Object.entries(value) as [string, unknown][];
    return Object.fromEntries(entries.sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
      .map(([key, entry]) => [key, canonical(entry)]));
  }
  return value;
}

async function prepare(options: ScanOptions, record: ReturnType<typeof phaseRecorder>, signal?: AbortSignal) {
  const root = await scanRoot(options.cwd ?? process.cwd(), options.root, signal);
  const config = await loadConfig(root, options.config);
  record('configuration');
  const files = await inventory(root, config, signal);
  record('inventory');
  const workspaces = await discoverWorkspaces(root, config, files);
  record('workspaces');
  const scope = {
    root: '.', workspaces: workspaces.map(workspace => workspace.root), mode: files.mode, excluded: files.excluded,
    adapters: Object.fromEntries(workspaces.map(workspace => [workspace.root, workspace.adapter]))
  };
  return { root, config, files, workspaces, scope };
}

export async function scanDuplicates(options: ScanOptions = {}, signal?: AbortSignal) {
  const record = phaseRecorder(options);
  const { root, config, files, scope } = await prepare(options, record, signal);
  const duplicates = await findDuplicates(root, files.assets, config.limits.concurrency, signal);
  record('duplicates');
  const diagnostics = [...files.diagnostics, ...duplicates.diagnostics];
  return {
    schemaVersion: 1,
    kind: 'duplicates' as const,
    complete: diagnostics.length === 0,
    scope,
    duplicateGroups: duplicates.groups,
    duplicateRedundantContentBytes: duplicates.groups.reduce((sum, group) => sum + group.redundantContentBytes, 0),
    diagnostics
  };
}

export async function scan(options: ScanOptions = {}, signal?: AbortSignal) {
  const record = phaseRecorder(options);
  const { root, config, files, workspaces, scope } = await prepare(options, record, signal);
  const shared = config.sharedAssetRoots.map(repoPath);
  const resolve = resolver(files.assets, config.limits.maxPatternMatches, shared);
  const diagnostics = files.diagnostics;
  const evidence = new Map(files.assets.map(asset => [asset.id, [] as Evidence[]]));
  const add = (ids: string[], kind: Evidence['kind'], code: string, explanation: string, source?: SourceSpan) => {
    for (const id of ids) evidence.get(id)?.push({ kind, code, assetIds: [id], explanation, ...(source && { source }) });
  };
  const metadata = new Set([options.config, options.baseline].filter(path => path !== undefined).map(repoPath));
  const sources = files.sources.filter(file => !metadata.has(file));

  for (let offset = 0; offset < sources.length; offset += config.limits.concurrency) {
    const batch = await Promise.all(sources.slice(offset, offset + config.limits.concurrency).map(async file => {
      try {
        const text = await sourceText(root, file, config.limits.maxSourceBytes, signal);
        return { file, text, output: extractor(file, text, config.customUrlProps) };
      } catch {
        signal?.throwIfAborted();
        return { file, text: '', output: { references: [], issues: [{ code: 'source.read', offset: 0 }] } };
      }
    }));
    for (const { file, text, output } of batch) {
      signal?.throwIfAborted();
      const workspace = workspaceFor(workspaces, file);
      const position = sourcePositions(file, text);
      for (const issue of output.issues) diagnostics.push({ code: issue.code, file, offset: issue.offset });
      for (const ref of output.references) {
        const resolution = resolve(ref, file, workspace);
        if (resolution.kind === 'unsupported' && resolution.coverage) {
          diagnostics.push({ code: 'reference.unsupported', file });
        }
        if ('ids' in resolution) {
          if (resolution.caseMismatch) diagnostics.push({
            code: 'reference.case-mismatch', file, offset: ref.start, severity: 'warning'
          });
          const explanation = resolution.ambiguous ? 'Reference matches multiple plausible asset paths' :
            resolution.caseMismatch ? 'Reference casing differs from the asset path' :
            resolution.kind === 'resolved' ? `Resolved asset reference in the ${workspace.adapter} workspace` :
            'Possible asset reference';
          add(resolution.ids, resolution.kind, ref.syntax, explanation, position(ref.start, ref.end));
        }
      }
    }
  }

  record('references');
  const duplicates = (options.duplicates ?? config.duplicates)
    ? await findDuplicates(root, files.assets, config.limits.concurrency, signal)
    : { groups: [], diagnostics: [] };
  diagnostics.push(...duplicates.diagnostics);
  record('duplicates');
  const keeps = config.keep.map(rule => ({ ...rule, match: picomatch(rule.glob, { dot: true }) }));
  const closed = new Map(workspaces.map(workspace => [workspace.root,
    workspace.closedWorldPublic.length ? picomatch(workspace.closedWorldPublic, { dot: true }) : () => false]));
  const published = new Map(workspaces.map(workspace => [workspace.root,
    workspace.published.length ? picomatch(workspace.published.flatMap(path => [path, path + '/**']), { dot: true }) : () => false]));
  const issuesByWorkspace = new Map<string, InventoryIssue>();
  let globalIssue: InventoryIssue | undefined;
  const coverageIssues = diagnostics.filter(issue => issue.severity !== 'warning');
  for (const issue of coverageIssues) {
    if (issue.file) issuesByWorkspace.set(workspaceFor(workspaces, issue.file).root, issue);
    else globalIssue = issue;
  }
  const assets = files.assets.map(asset => {
    const workspace = workspaceFor(workspaces, asset.id);
    const local = posix.relative(workspace.root, asset.id);
    const publicRoot = workspace.publicRoots.find(mapping => contains(mapping.directory, asset.id));
    for (const rule of keeps) {
      if (rule.match(asset.id)) add([asset.id], 'policy', 'config.keep', rule.reason);
    }
    if (workspace.adapter === 'next' && (conventionalNext.test(local) || /^(?:public\/)?favicon\.ico$/iu.test(local))) {
      add([asset.id], 'convention', 'next.metadata', 'Next.js metadata file convention');
    }
    if (published.get(workspace.root)?.(local)) {
      add([asset.id], 'convention', 'package.exposed', 'Asset is included in the package publication configuration');
    }
    if (publicRoot && !closed.get(workspace.root)?.(local)) {
      add([asset.id], 'coverage', 'public.external-unknown', 'External URL use is unknown');
    }
    const issue = globalIssue ?? issuesByWorkspace.get(workspace.root) ??
      (shared.some(key => contains(key, asset.id)) ? coverageIssues[0] : undefined);
    if (issue) add([asset.id], 'coverage', issue.code, 'Analysis coverage is incomplete in this scope');
    const items = evidence.get(asset.id)!;
    return { asset: { ...asset, workspaceId: workspace.root }, status: classify(items), evidence: items };
  });
  const counts = { assets: assets.length, referenced: 0, protected: 0, uncertain: 0, candidate: 0 };
  let candidateBytes = 0;
  for (const result of assets) {
    counts[result.status]++;
    if (result.status === 'candidate') candidateBytes += result.asset.bytes;
  }
  record('classification');
  return {
    duplicateGroups: duplicates.groups,
    duplicateRedundantContentBytes: duplicates.groups.reduce((sum, group) => sum + group.redundantContentBytes, 0),
    scopeFingerprint: createHash('sha256').update(JSON.stringify(canonical([1, config, workspaces, files.mode]))).digest('hex'),
    schemaVersion: 1, toolVersion: '0.1.0', positionEncoding: 'utf-16',
    scope,
    complete: coverageIssues.length === 0, sourceFiles: sources.length, counts, candidateBytes, assets, diagnostics
  };
}
