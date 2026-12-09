import { posix } from 'node:path';
import picomatch from 'picomatch';
import type { Reference } from '../extractors/types.js';
import type { InventoryAsset } from '../core/inventory.js';
import { contains } from '../core/workspace.js';
import type { Workspace } from '../core/workspace.js';

type Resolution =
  | { kind: 'resolved' | 'weak' | 'pattern'; ids: string[]; caseMismatch?: boolean; ambiguous?: boolean }
  | { kind: 'unsupported'; coverage: boolean }
  | { kind: 'external' | 'missing' };

function aliasMatch(value: string, alias: string, target: string) {
  const star = alias.indexOf('*');
  if (star < 0) return alias === value ? target : undefined;
  const prefix = alias.slice(0, star);
  const suffix = alias.slice(star + 1);
  if (!value.startsWith(prefix) || !value.endsWith(suffix) || value.length < prefix.length + suffix.length) return undefined;
  return target.replace('*', value.slice(prefix.length, suffix ? -suffix.length : undefined));
}

function normalPublicPath(value: string) {
  const segments: string[] = [];
  for (const segment of value.split('/')) {
    if (!segment || segment === '.') continue;
    if (segment === '..') {
      if (!segments.length) return undefined;
      segments.pop();
    } else {
      segments.push(segment);
    }
  }
  return segments.join('/');
}

export function resolver(assets: InventoryAsset[], maxMatches: number, shared: string[]) {
  const exact = new Set(assets.map(asset => asset.id));
  const folded = new Map<string, string[]>();
  const basenames = new Map<string, string[]>();
  for (const { id } of assets) {
    const basename = posix.basename(id).toLowerCase();
    const names = basenames.get(basename) ?? [];
    names.push(id);
    basenames.set(basename, names);
    const lower = id.toLowerCase();
    const matches = folded.get(lower) ?? [];
    matches.push(id);
    folded.set(lower, matches);
  }
  const resolvePaths = (paths: string[], weak: boolean): Resolution => {
    const matches = new Set<string>();
    let caseMismatch = false;
    for (const path of paths) {
      if (exact.has(path)) {
        matches.add(path);
      } else {
        const plausible = folded.get(path.toLowerCase()) ?? [];
        caseMismatch ||= plausible.length > 0;
        for (const id of plausible) matches.add(id);
      }
    }
    const ids = [...matches].sort();
    if (!ids.length) return { kind: 'missing' };
    const ambiguous = ids.length > 1;
    if (caseMismatch || ambiguous) return {
      kind: 'weak', ids, ...(caseMismatch && { caseMismatch }), ...(ambiguous && { ambiguous })
    };
    return { kind: weak ? 'weak' : 'resolved', ids };
  };

  const ordered = [...exact].sort();
  function candidatesFor(patterns: string[]) {
    const matches = new Set<string>();
    for (const pattern of patterns) {
      const prefix = pattern.split(/[\u0000*?]/u, 1)[0] ?? '';
      if (!prefix) return ordered;
      let low = 0;
      let high = ordered.length;
      while (low < high) {
        const pivot = (low + high) >>> 1;
        if (ordered[pivot]! < prefix) low = pivot + 1;
        else high = pivot;
      }
      while (low < ordered.length && ordered[low]!.startsWith(prefix)) matches.add(ordered[low++]!);
    }
    return matches;
  }

  return (ref: Reference, file: string, workspace: Workspace): Resolution => {
    let value = ref.value.trim();
    if (!value || value.startsWith('#') || value.startsWith('//') ||
        /^[a-z][a-z0-9+.-]*:/iu.test(value)) return { kind: 'external' };
    let weak = ref.mode === 'unknown';
    if (ref.mode === 'web-url' || ref.mode === 'file-relative' || (ref.mode === 'unknown' && value.startsWith('/'))) {
      value = value.split(/[?#]/u, 1)[0]!;
      try {
        if (/%(?:2f|5c|00)/iu.test(value)) return { kind: 'unsupported', coverage: true };
        value = decodeURIComponent(value);
      } catch {
        return { kind: 'unsupported', coverage: true };
      }
    } else if (ref.mode !== 'glob' && (value.includes('?') || value.includes('#'))) {
      const suffix = value.match(/[?#].*$/u)?.[0];
      weak ||= workspace.adapter !== 'vite' || !/^\?(?:url|raw|inline|no-inline)$/u.test(suffix ?? '');
      value = value.split(/[?#]/u, 1)[0]!;
    }
    if (value.includes('\\')) return { kind: 'unsupported', coverage: !weak };
    const paths: string[] = [];
    let routeUnknown = false;
    if (ref.mode === 'glob' && value.startsWith('/')) {
      const local = normalPublicPath(value.slice(1));
      if (local === undefined) return { kind: 'unsupported', coverage: true };
      paths.push(posix.join(workspace.root, local));
    } else if (value.startsWith('/')) {
      if (ref.mode === 'module' && workspace.adapter === 'vite') {
        const local = normalPublicPath(value.slice(1));
        if (local !== undefined) paths.push(posix.join(workspace.root, local));
      }
      const roots = workspace.publicRoots.filter(root => value.startsWith(root.urlPrefix))
        .sort((a, b) => b.urlPrefix.length - a.urlPrefix.length);
      const longest = roots[0]?.urlPrefix.length;
      for (const root of roots) {
        if (root.urlPrefix.length !== longest) break;
        const local = normalPublicPath(value.slice(root.urlPrefix.length));
        if (local !== undefined) paths.push(posix.join(root.directory, local));
      }
      weak ||= workspace.unknownConfiguration && !roots.length;
    } else if ((ref.mode === 'module' || (ref.mode === 'glob' && !ref.dynamic)) && !value.startsWith('.')) {
      for (const [alias, destination] of Object.entries(workspace.aliases)) {
        const match = aliasMatch(value, alias, destination);
        if (match !== undefined) {
          const mapped = posix.join(workspace.root, match);
          if (contains(workspace.root, mapped)) paths.push(mapped);
        }
      }
      if (!paths.length) {
        for (const [alias, targets] of Object.entries(workspace.tsPaths.entries)) {
          for (const target of targets) {
            const mapped = aliasMatch(value, alias, target);
            if (mapped !== undefined) paths.push(posix.normalize(mapped));
          }
        }
        if (workspace.tsPaths.base) paths.push(posix.join(workspace.tsPaths.base, value));
        if (paths.length) weak ||= workspace.adapter !== 'next';
      }
      if (ref.mode === 'glob' && !paths.length) return { kind: 'unsupported', coverage: true };
      if (!paths.length && /\.[a-z0-9]{2,6}$/iu.test(value) && workspace.unknownConfiguration) {
        return { kind: 'unsupported', coverage: true };
      }
    } else if (ref.mode === 'web-url' && (ref.syntax.startsWith('jsx.') || ref.syntax.startsWith('js.'))) {
      routeUnknown = true;
      weak = true;
    } else if (ref.mode !== 'unknown' || value.includes('/')) {
      paths.push(posix.join(posix.dirname(file), value));
      if (ref.mode === 'unknown') paths.push(posix.join(workspace.root, value));
    }
    const safe = paths.filter(path => path !== '..' && !path.startsWith('../') && !path.startsWith('/'));
    if (ref.dynamic || ref.mode === 'glob' || routeUnknown) {
      if (ref.mode === 'glob' && (workspace.adapter !== 'vite' || /[!{}()[\]]/u.test(value))) {
        return { kind: 'unsupported', coverage: true };
      }
      if (routeUnknown) {
        const suffix = value.replace(/^(?:\.\.?\/)+/u, '');
        if (suffix && suffix !== '\u0000') safe.push(`**/${suffix}`);
      }
      const patterns = safe.map(path => path.replace(/\u0000+/gu, '**'));
      const hasBound = value !== '\u0000' && patterns.length > 0;
      if (!hasBound && weak && ref.mode === 'unknown') return { kind: 'missing' };
      const matches = hasBound ? picomatch(patterns, { dot: true, noext: true, nobrace: true }) : () => true;
      const ids: string[] = [];
      for (const id of hasBound ? candidatesFor(safe) : ordered) {
        if ((!hasBound || routeUnknown) &&
            !contains(workspace.root, id) && !shared.some(key => contains(key, id))) continue;
        if (!matches(id) && !(ref.dynamic && hasBound && safe.some(pattern => {
          const segments = pattern.split('\u0000');
          return id.startsWith(segments[0]!) && id.endsWith(segments.at(-1)!);
        }))) continue;
        ids.push(id);
        if (ids.length > maxMatches) return { kind: 'unsupported', coverage: true };
      }
      return ids.length ? { kind: ref.mode === 'glob' && !ref.dynamic && !weak ? 'resolved' : 'pattern', ids: ids.sort() } : { kind: 'missing' };
    }
    if (ref.mode === 'unknown' && !value.includes('/')) {
      const ids = (basenames.get(value.toLowerCase()) ?? []).filter(id =>
        contains(workspace.root, id) || shared.some(key => contains(key, id)));
      if (ids.length > maxMatches) return { kind: 'unsupported', coverage: true };
      return ids.length ? { kind: 'weak', ids } : { kind: 'missing' };
    }
    return resolvePaths(safe, weak);
  };
}
