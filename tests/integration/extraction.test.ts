import { expect, test } from 'vitest';
import { extractCss } from '../../src/extractors/css.js';
import { extractJavaScript } from '../../src/extractors/javascript.js';

test('extracts imports and bounded JSX paths with source positions', () => {
  const text = "import logo from './logo.svg';\nconst image = <img src={`/avatars/${id}.svg`} />;";
  const result = extractJavaScript('App.tsx', text);
  expect(result.issues).toEqual([]);
  expect(result.references.map(ref => [ref.mode, ref.value, text.slice(ref.start, ref.end)])).toEqual([
    ['module', './logo.svg', "'./logo.svg'"],
    ['web-url', '/avatars/\u0000.svg', '`/avatars/${id}.svg`']
  ]);
});

test('extracts CSS font and image-set URLs without reading source maps', () => {
  const result = extractCss('@font-face { src: url("./font.woff2") } .card { background: image-set("one.webp" 1x, url(two.webp) 2x) } /*# sourceMappingURL=/nonexistent.map */');
  expect(result.issues).toEqual([]);
  expect(result.references.map(ref => ref.value)).toEqual(['./font.woff2', 'one.webp', 'two.webp']);
});
