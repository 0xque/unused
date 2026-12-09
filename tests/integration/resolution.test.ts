import { expect, test } from 'vitest';
import { resolver } from '../../src/resolver/resolve.js';
import type { Workspace } from '../../src/core/workspace.js';

const workspace: Workspace = {
  root: 'app', adapter: 'vite', publicRoots: [{ directory: 'app/public', urlPrefix: '/' }],
  aliases: {}, closedWorldPublic: [], unknownConfiguration: false, published: [],
  tsPaths: { entries: {}, incomplete: false }
};

test('bounded generated path variants stay within mappings and resolve deterministically', () => {
  const assets = Array.from({ length: 64 }, (_, i) =>
    ({ id: `app/public/icons/${i}.svg`, bytes: i, kind: 'image' as const }));
  const resolve = resolver(assets, 64, []);
  for (let i = 0; i < 128; i++) {
    const id = (i * 37) % assets.length;
    const target = assets[id]!.id;
    expect(resolve({
      value: `/icons/${id}.svg?x=${i}#glyph`, mode: 'web-url', syntax: 'html.src',
      start: 0, end: 0, dynamic: false
    }, 'app/index.html', workspace)).toEqual({ kind: 'resolved', ids: [target] });
    expect(resolve({
      value: `/%2e%2e/public/icons/${id}.svg`, mode: 'web-url', syntax: 'html.src',
      start: 0, end: 0, dynamic: false
    }, 'app/index.html', workspace)).toEqual({ kind: 'missing' });
  }
});
