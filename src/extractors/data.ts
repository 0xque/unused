import { parseTree } from 'jsonc-parser';
import type { Node, ParseError } from 'jsonc-parser';
import remarkGfm from 'remark-gfm';
import remarkParse from 'remark-parse';
import { unified } from 'unified';
import { extractHtml } from './html.js';
import type { Extraction } from './types.js';

const markdown = unified().use(remarkParse).use(remarkGfm);

export function extractMarkdown(text: string): Extraction {
  const references: Extraction['references'] = [];
  const issues: Extraction['issues'] = [];
  const definitions = new Map<string, { url: string; start: number; end: number }>();
  const used = new Set<string>();
  const parsed = markdown.parse(text);
  const pending: (typeof parsed | (typeof parsed.children)[number])[] = [parsed];
  while (pending.length) {
    const node = pending.pop()!;
    const start = node.position?.start.offset ?? 0;
    const end = node.position?.end.offset ?? start;
    if ((node.type === 'link' || node.type === 'image') && 'url' in node) {
      references.push({ value: node.url, start, end, syntax: `markdown.${node.type}`, mode: 'file-relative', dynamic: false });
    } else if (node.type === 'definition' && 'identifier' in node && 'url' in node) {
      if (!definitions.has(node.identifier)) definitions.set(node.identifier, { url: node.url, start, end });
    } else if ((node.type === 'linkReference' || node.type === 'imageReference') && 'identifier' in node) {
      used.add(node.identifier);
    } else if (node.type === 'html' && 'value' in node) {
      const extracted = extractHtml(node.value, true);
      references.push(...extracted.references.map(ref => ({ ...ref, start: ref.start + start, end: ref.end + start })));
      issues.push(...extracted.issues.map(issue => ({ ...issue, offset: issue.offset + start })));
    }
    if ('children' in node) {
      for (let index = node.children.length - 1; index >= 0; index--) pending.push(node.children[index]!);
    }
  }
  for (const key of used) {
    const definition = definitions.get(key);
    if (definition) references.push({
      value: definition.url, start: definition.start, end: definition.end,
      syntax: 'markdown.definition', mode: 'file-relative', dynamic: false
    });
  }
  return { references, issues };
}

export function extractJson(file: string, text: string, urlProps: string[] = []): Extraction {
  const errors: ParseError[] = [];
  const jsonc = file.endsWith('.jsonc');
  const root = parseTree(text, errors, { disallowComments: !jsonc, allowTrailingComma: jsonc });
  if (!root || errors.length) return {
    references: [], issues: (errors.length ? errors : [{ offset: 0 }]).map(error => ({ code: 'data.parse', offset: error.offset }))
  };
  const references: Extraction['references'] = [];
  const pending: Node[] = [root];
  const manifest = /(?:^|\/)(?:manifest\.json|[^/]+\.webmanifest)$/iu.test(file);
  while (pending.length) {
    const node = pending.pop()!;
    if (node.type === 'property') {
      const [key, value] = node.children ?? [];
      if (value?.type === 'string' && typeof value.value === 'string') {
        const name: unknown = key?.value;
        const known = typeof name === 'string' && (urlProps.includes(name) ||
          (manifest && name === 'src' && node.parent?.parent?.parent?.children?.[0]?.value === 'icons'));
        references.push({
          value: value.value, mode: known ? 'web-url' : 'unknown', syntax: 'data.string',
          dynamic: false, start: value.offset, end: value.offset + value.length
        });
        continue;
      }
      if (value) pending.push(value);
    } else if (node.type === 'string' && typeof node.value === 'string') {
      references.push({
        value: node.value, mode: 'unknown', syntax: 'data.string',
        dynamic: false, start: node.offset, end: node.offset + node.length
      });
    } else {
      for (const child of node.children ?? []) pending.push(child);
    }
  }
  return { references, issues: [] };
}
