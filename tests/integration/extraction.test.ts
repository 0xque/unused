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

test('extracts every URL from a JSX background shorthand without treating paint values as paths', () => {
  const value = "'linear-gradient(red, blue), url(/hero.svg) center/cover, image-set(\"/fallback.webp\" 2x)'";
  const text = `<div style={({ 'background': ${value}, backgroundImage: 'url(/texture.svg)' })} />;`;
  const result = extractJavaScript('App.tsx', text);
  expect(result.issues).toEqual([]);
  expect(result.references.map(ref => [ref.syntax, ref.mode, ref.value, text.slice(ref.start, ref.end)])).toEqual([
    ['js.property', 'web-url', '/hero.svg', value],
    ['js.property', 'web-url', '/fallback.webp', value],
    ['js.property', 'web-url', '/texture.svg', "'url(/texture.svg)'"]
  ]);
  expect(extractJavaScript('App.tsx', '<div style={{ background: "#dadada" }} />;').references).toEqual([]);
  expect(extractJavaScript('App.tsx', 'const profile = { background: lookup() };').references).toEqual([]);
});
