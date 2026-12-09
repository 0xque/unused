import postcss from 'postcss';
import valueParser from 'postcss-value-parser';
import type { Extraction } from './types.js';

function unescapeCss(value: string) {
  return value.replace(/\\(?:([a-f0-9]{1,6})(?:\r\n|[\t\n\f\r ])?|(\r\n|[\n\f\r])|([^\n\f\r]))/giu,
    (_match, hex: string | undefined, newline: string | undefined, char: string | undefined) => {
      if (newline) return '';
      if (!hex) return char ?? '';
      const point = Number.parseInt(hex, 16);
      return point > 0 && point <= 0x10ffff && !(point >= 0xd800 && point <= 0xdfff)
        ? String.fromCodePoint(point) : '\ufffd';
    });
}

export function extractCss(text: string): Extraction {
  const references: Extraction['references'] = [];
  const issues: Extraction['issues'] = [];
  try {
    const root = postcss.parse(text, { map: false });
    function inspect(value: string, offset: number) {
      const values = valueParser(value);
      const emit = (item: ReturnType<typeof valueParser>['nodes'][number]) => {
        references.push({
          mode: 'web-url', syntax: 'css.url', value: unescapeCss(item.value), dynamic: false,
          start: offset + item.sourceIndex, end: offset + item.sourceEndIndex
        });
      };
      values.walk(node => {
        if (node.type !== 'function') return;
        if (node.unclosed) {
          issues.push({ code: 'css.unclosed-function', offset: offset + node.sourceIndex });
          return false;
        }
        const name = unescapeCss(node.value).toLowerCase();
        if (name === 'url') {
          const items = node.nodes.filter(item => item.type !== 'space' && item.type !== 'comment');
          const item = items[0];
          if (item && items.length === 1 && (item.type === 'string' ||
              (item.type === 'word' && /^(?:\\[\s\S]|[^\\()])*$/u.test(item.value)))) {
            emit(item);
          } else {
            issues.push({ code: 'css.unsupported-url', offset: offset + node.sourceIndex });
          }
          return false;
        }
        if (name === 'image-set' || name === '-webkit-image-set') {
          let first = true;
          for (const item of node.nodes) {
            if (item.type === 'space' || item.type === 'comment') continue;
            if (first && item.type === 'string') emit(item);
            if (first && item.type === 'function' && /^(?:var|env|attr)$/iu.test(unescapeCss(item.value))) {
              references.push({
                mode: 'web-url', syntax: 'css.dynamic-image-set', value: '\u0000', dynamic: true,
                start: offset + item.sourceIndex, end: offset + item.sourceEndIndex
              });
            }
            first = item.type === 'div' && item.value === ',';
          }
        }
      });
    }
    root.walkDecls(declaration => {
      const base = declaration.source?.start?.offset ?? 0;
      const raw = declaration.raws.value?.raw ?? declaration.value;
      inspect(raw, base + declaration.prop.length + (declaration.raws.between?.length ?? 1));
    });
    root.walkAtRules('import', rule => {
      const base = (rule.source?.start?.offset ?? 0) + rule.name.length + 1 + (rule.raws.afterName?.length ?? 0);
      const first = valueParser(rule.params).nodes.find(item => item.type !== 'comment' && item.type !== 'space');
      if (first?.type === 'string') {
        references.push({
          syntax: 'css.import', mode: 'web-url', value: unescapeCss(first.value), dynamic: false,
          start: base + first.sourceIndex, end: base + first.sourceEndIndex
        });
      } else {
        inspect(rule.params, base);
      }
    });
  } catch {
    return { references: [], issues: [{ code: 'css.parse', offset: 0 }] };
  }
  return { references, issues };
}
