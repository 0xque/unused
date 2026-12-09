import { posix } from 'node:path';
import { parse, parseFragment } from 'parse5';
import type { DefaultTreeAdapterMap } from 'parse5';
import { extractCss } from './css.js';
import { extractJavaScript } from './javascript.js';
import { srcset } from './types.js';
import type { Extraction } from './types.js';

const attrsByTag: Record<string, string[]> = {
  img: ['src', 'srcset'], source: ['src', 'srcset'], audio: ['src'],
  video: ['src', 'poster'], track: ['src'], link: ['href'], object: ['data'],
  image: ['href'], use: ['href'], input: ['src']
};
const imageMeta = /^(?:og:image(?::(?:url|secure_url))?|twitter:image(?::src)?|msapplication-tileimage)$/iu;

export function extractHtml(text: string, fragment = false, svg = false): Extraction {
  const references: Extraction['references'] = [];
  const issues: Extraction['issues'] = [];
  const svgText = svg ? text.replace(/^<\?xml\s+version=["']1\.[01]["'](?:\s+encoding=["']utf-8["'])?(?:\s+standalone=["'](?:yes|no)["'])?\s*\?>/iu,
    declaration => ' '.repeat(declaration.length))
    .replace(/^(?:\s|<!--(?:(?!-->)[\s\S])*-->)*<!DOCTYPE\s+svg\s+PUBLIC\s+"-\/\/W3C\/\/DTD SVG 1\.1\/\/EN"\s+"https?:\/\/www\.w3\.org\/Graphics\/SVG\/1\.1\/DTD\/svg11\.dtd"\s*>/u,
      declaration => declaration.replace(/[^\r\n]/g, ' ')) : text;
  if (svg && (/<!\s*(?:ENTITY|DOCTYPE)|<\?/iu.test(svgText) || /&(?!(?:amp|lt|gt|quot|apos);)[a-z][\w.-]*;/iu.test(svgText))) {
    return { references, issues: [{ code: 'svg.unsupported-xml', offset: 0 }] };
  }
  const options = {
    sourceCodeLocationInfo: true as const,
    onParseError(error: { code: string; startOffset: number }) {
      if (error.code !== 'missing-doctype' && error.code !== 'abandoned-head-element-child') issues.push({ code: 'html.parse', offset: error.startOffset });
    }
  };
  const bases: { value: string; offset: number }[] = [];
  const tree = fragment || svg ? parseFragment(svgText, options) : parse(text, options);
  function append(child: Extraction, base: number) {
    references.push(...child.references.map(ref => ({ ...ref, start: base + ref.start, end: base + ref.end })));
    issues.push(...child.issues.map(issue => ({ ...issue, offset: base + issue.offset })));
  }
  function visit(node: DefaultTreeAdapterMap['node']) {
    if ('tagName' in node) {
      const tag = node.tagName;
      const attrs = new Map(node.attrs.map(attr => [attr.name, attr.value]));
      const names = new Set(attrsByTag[tag] ?? []);
      if (tag === 'a' && attrs.has('download')) names.add('href');
      if (tag === 'meta' && imageMeta.test(attrs.get('property') ?? attrs.get('name') ?? '')) names.add('content');
      const base = tag === 'base' ? attrs.get('href') : undefined;
      if (base !== undefined) bases.push({ value: base.trim(), offset: node.sourceCodeLocation?.startOffset ?? 0 });
      for (const attr of node.attrs) {
        const key = attr.prefix ? `${attr.prefix}:${attr.name}` : attr.name;
        const location = node.sourceCodeLocation?.attrs?.[key] ?? node.sourceCodeLocation?.attrs?.[attr.name];
        if (!location) continue;
        if (attr.name === 'style') {
          const raw = text.slice(location.startOffset, location.endOffset);
          const equals = raw.indexOf('=');
          if (equals < 0) continue;
          const rawValue = raw.slice(equals + 1).trimStart();
          const quoted = rawValue.startsWith('"') || rawValue.startsWith("'");
          const valueStart = location.endOffset - rawValue.length + Number(quoted);
          const decoded = extractCss(`x{${attr.value}}`);
          if (text.slice(valueStart, location.endOffset - Number(quoted)) === attr.value) {
            append(decoded, valueStart - 2);
          } else {
            references.push(...decoded.references.map(ref => ({ ...ref, start: location.startOffset, end: location.endOffset })));
            issues.push(...decoded.issues.map(issue => ({ ...issue, offset: location.startOffset })));
          }
        }
        if (!names.has(attr.name)) continue;
        for (const value of attr.name === 'srcset' ? srcset(attr.value) : [attr.value]) {
          references.push({
            syntax: `${svg ? 'svg' : 'html'}.${attr.name}`, mode: 'web-url', value, dynamic: false,
            start: location.startOffset, end: location.endOffset
          });
        }
      }
      const location = node.sourceCodeLocation;
      if ((tag === 'style' || tag === 'script') && location?.startTag && location.endTag) {
        const base = location.startTag.endOffset;
        const content = text.slice(base, location.endTag.startOffset);
        const type = attrs.get('type')?.trim().toLowerCase();
        if (tag === 'style' && (!type || type === 'text/css')) append(extractCss(content), base);
        else if (tag === 'script' && !attrs.has('src') && (!type || /^(?:module|(?:text|application)\/javascript)$/u.test(type))) {
          append(extractJavaScript('inline.js', content), base);
        } else if (content.trim()) {
          issues.push({ code: 'html.unsupported-inline', offset: base });
        }
      }
      if ('content' in node) visit((node as DefaultTreeAdapterMap['template']).content);
    }
    if ('childNodes' in node) node.childNodes.forEach(visit);
  }
  visit(tree);
  if (!bases.length) return { references, issues };
  const base = bases[0]!;
  if (bases.length > 1 || !base.value || /^(?:[a-z][a-z0-9+.-]*:|\/\/)|[?#\\]/iu.test(base.value)) {
    issues.push({ code: 'html.unsupported-base', offset: base.offset });
    return { references: references.map(ref => ({ ...ref, mode: 'unknown' })), issues };
  }
  const directory = base.value.endsWith('/') ? base.value : posix.dirname(base.value);
  return {
    references: references.map(ref => {
      if (ref.mode !== 'web-url' || ref.dynamic || !ref.value ||
          /^(?:[a-z][a-z0-9+.-]*:|\/|#)/iu.test(ref.value)) return ref;
      return { ...ref, value: posix.join(directory, ref.value) };
    }),
    issues
  };
}
