#!/usr/bin/env node
import { Command, InvalidArgumentError, Option } from 'commander';
import { findings, readBaseline, writeBaseline } from './analysis/baseline.js';
import { scan, scanDuplicates } from './core/engine.js';
import { checkedStat, InputError, repoPath } from './core/paths.js';
import { scanRoot } from './core/inventory.js';

type Report = Awaited<ReturnType<typeof scan>>;
interface Options {
  root?: string;
  config?: string;
  format: 'text' | 'json';
  quiet?: boolean;
  verbose?: boolean;
  duplicates?: boolean;
  baseline?: string;
  failOn?: 'candidate' | 'duplicate' | 'none';
  out?: string;
  force?: boolean;
}

const abort = new AbortController();
process.once('SIGINT', () => abort.abort());
const program = new Command().name('unused').description('Find and explain frontend asset cleanup candidates')
  .version('0.1.0').showHelpAfterError().exitOverride();
const safe = (value: string) => value.replace(/[\p{Cc}\p{Cf}]/gu, char => '\\u{' + char.codePointAt(0)!.toString(16) + '}');
const inputPath = (path: string) => repoPath(process.platform === 'win32' ? path.replaceAll('\\', '/') : path);
const bytes = (value: number) => value < 1000 ? `${value} B` :
  value < 1e6 ? `${(value / 1000).toFixed(1)} KB` : `${(value / 1e6).toFixed(1)} MB`;

function common(command: Command) {
  return command.option('--root <directory>').option('--config <file>', 'Read configuration from a relative path', inputPath)
    .addOption(new Option('--format <format>').choices(['text', 'json']).default('text'))
    .option('--no-color').option('--quiet').option('--verbose');
}
function validate(options: Options) {
  if (options.quiet && options.verbose) throw new InvalidArgumentError('--quiet and --verbose cannot be combined');
}
function emit(options: Options, value: unknown, lines: string[]) {
  console.log(options.format === 'json' ? JSON.stringify(value, null, options.quiet ? 0 : 2) : lines.join('\n'));
}
function summary(report: Report, options: Options) {
  const { counts } = report;
  const lines = [
    `${report.sourceFiles} source files · ${counts.assets} assets · ${report.scope.workspaces.length} workspace${report.scope.workspaces.length === 1 ? '' : 's'}`,
    `${counts.candidate} candidates · ${counts.uncertain} uncertain · ${counts.protected} protected · ${counts.referenced} referenced`,
    `${bytes(report.candidateBytes)} candidate file lengths`,
    `${report.duplicateGroups.length} exact duplicate group${report.duplicateGroups.length === 1 ? '' : 's'} · ${bytes(report.duplicateRedundantContentBytes)} redundant content`
  ];
  if (!options.quiet) {
    for (const result of report.assets) {
      if (result.status === 'candidate' || result.status === 'uncertain' || options.verbose) {
        const reason = result.status === 'uncertain' && result.evidence[0] ? `  ${safe(result.evidence[0].explanation)}` : '';
        lines.push(`${result.status}  ${safe(result.asset.id)}  ${bytes(result.asset.bytes)}${reason}`);
      }
    }
    for (const group of report.duplicateGroups) {
      lines.push(group.members.map(safe).join(' = ') + ` · ${bytes(group.bytesEach)} each`);
    }
  }
  if (!report.complete) lines.push(`Analysis incomplete · ${report.diagnostics.length} diagnostics`);
  lines.push('No files changed.');
  return lines;
}

function handleDiagnostics(result: Pick<Report, 'complete' | 'diagnostics'>) {
  abort.signal.throwIfAborted();
  if (!result.complete) process.exitCode = 3;
  for (const diagnostic of result.diagnostics) {
    const prefix = diagnostic.severity === 'warning' ? 'warning ' : '';
    console.error(`${prefix}${diagnostic.code}${diagnostic.file ? '  ' + safe(diagnostic.file) : ''}`);
  }
}
async function run(options: Options, overrides: Parameters<typeof scan>[0] = {}) {
  validate(options);
  const result = await scan({ root: options.root, config: options.config, ...overrides }, abort.signal);
  handleDiagnostics(result);
  return result;
}

common(program.command('scan').description('Scan assets and explain their usage'))
  .option('--no-duplicates').action(async (options: Options) => {
    const report = await run(options, { duplicates: options.duplicates === false ? false : undefined });
    emit(options, report, summary(report, options));
  });
common(program.command('why <path>').description('Explain a specific asset'))
  .action(async (path: string, options: Options) => {
    const key = inputPath(path);
    const report = await run(options, { duplicates: false });
    const result = report.assets.find(entry => entry.asset.id === key);
    if (!result) throw new InputError('Asset is outside the inventory');
    const lines = [`${safe(key)} · ${result.status}`];
    for (const item of result.evidence) {
      const source = item.source ? ` (${safe(item.source.file)}:${item.source.line}:${item.source.column})` : '';
      lines.push(`${item.code}  ${safe(item.explanation)}${source}`);
    }
    const adapter = report.scope.adapters[result.asset.workspaceId] ?? 'generic';
    lines.push(`Workspace ${safe(result.asset.workspaceId)} · ${adapter} · ${report.scope.mode}`);
    if (result.status === 'candidate') {
      lines.push(`No usage evidence found across ${report.sourceFiles} inspected source files in ${report.scope.workspaces.length} workspace${report.scope.workspaces.length === 1 ? '' : 's'}.`);
      lines.push('External consumers and runtime-only references may still use this asset.');
    }
    emit(options, {
      schemaVersion: 1, kind: 'why', complete: report.complete,
      scope: report.scope, sourceFiles: report.sourceFiles, ...result, diagnostics: report.diagnostics
    }, lines);
  });
common(program.command('duplicates').description('Find byte-identical assets'))
  .action(async (options: Options) => {
    validate(options);
    const report = await scanDuplicates(options, abort.signal);
    handleDiagnostics(report);
    emit(options, report, [
      `${report.duplicateGroups.length} exact duplicate group${report.duplicateGroups.length === 1 ? '' : 's'}`,
      ...report.duplicateGroups.map(group => group.members.map(safe).join(' = ') + ` · ${bytes(group.bytesEach)} each`)
    ]);
  });
common(program.command('check').description('Apply a policy to new findings'))
  .option('--baseline <file>', 'Read a reviewed baseline', inputPath)
  .addOption(new Option('--fail-on <policy>').choices(['candidate', 'duplicate', 'none']).default('none'))
  .action(async (options: Options) => {
    const root = await scanRoot(process.cwd(), options.root, abort.signal);
    let baselinePath = options.baseline;
    if (baselinePath === undefined) {
      try {
        await checkedStat(root, 'unused.baseline.json');
        baselinePath = 'unused.baseline.json';
      } catch (error) {
        if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error;
      }
    }
    const baseline = baselinePath ? await readBaseline(root, baselinePath) : undefined;
    const report = await run(options, { baseline: baselinePath, duplicates: options.failOn === 'duplicate' ? true : undefined });
    if (baseline && baseline.scopeFingerprint !== report.scopeFingerprint) throw new InputError('Baseline scan scope differs');
    const found = findings(report);
    const knownCandidates = new Set(baseline?.candidates);
    const knownDuplicates = new Set(baseline?.duplicates);
    const newCandidates = found.candidates.filter(id => !knownCandidates.has(id));
    const newDuplicates = found.duplicates.filter(id => !knownDuplicates.has(id));
    if (report.complete && ((options.failOn === 'candidate' && newCandidates.length) ||
        (options.failOn === 'duplicate' && newDuplicates.length))) process.exitCode = 1;
    emit(options, { ...report, newCandidates, newDuplicates }, [
      ...summary(report, options), `${newCandidates.length} new candidates · ${newDuplicates.length} new duplicate groups`
    ]);
  });
const baseline = program.command('baseline').description('Manage reviewed findings');
common(baseline.command('create').description('Write a baseline after a complete scan'))
  .requiredOption('--out <file>').option('--force')
  .action(async (options: Options) => {
    const key = inputPath(options.out!);
    const root = await scanRoot(process.cwd(), options.root, abort.signal);
    const report = await run(options, { baseline: key, duplicates: true });
    if (!report.complete) {
      emit(options, report, summary(report, options));
      return;
    }
    const result = await writeBaseline(root, key, report, options.force ?? false);
    emit(options, result, [`Wrote ${safe(key)} with ${result.candidates.length} candidates and ${result.duplicates.length} duplicate groups`]);
  });
common(baseline.command('show <file>').description('Validate and read a baseline'))
  .action(async (path: string, options: Options) => {
    validate(options);
    const root = await scanRoot(process.cwd(), options.root, abort.signal);
    const result = await readBaseline(root, inputPath(path));
    emit(options, result, [`Baseline created ${result.createdAt}`, `${result.candidates.length} candidates · ${result.duplicates.length} duplicate groups`]);
  });

try {
  await program.parseAsync();
} catch (error) {
  if (abort.signal.aborted) process.exitCode = 130;
  else if (error instanceof Error && 'code' in error && typeof error.code === 'string' && error.code.startsWith('commander.')) {
    process.exitCode = error.code === 'commander.helpDisplayed' || error.code === 'commander.version' ||
      error.code === 'commander.help' ? 0 : 2;
    if (error instanceof InvalidArgumentError) console.error(safe(error.message));
  } else if (error instanceof InputError) {
    console.error(safe(error.message));
    process.exitCode = 2;
  } else {
    console.error('Unused could not complete the operation.');
    process.exitCode = 3;
  }
}
