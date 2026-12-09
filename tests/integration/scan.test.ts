import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { expect, test } from 'vitest';
import { scan } from '../../src/index.js';

async function withProject(files: Record<string, string>, verify: (root: string) => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), 'unused-project-'));
  try {
    for (const [file, value] of Object.entries(files)) {
      const path = join(root, file);
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, value);
    }
    await verify(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

const svg = '<svg xmlns="http://www.w3.org/2000/svg"></svg>';
const cases = [
  ['static import', 'src/App.ts', 'import icon from "./icon.svg";', 'referenced', 'js.import'],
  ['dynamic import', 'src/App.ts', 'import("./icon.svg");', 'referenced', 'js.dynamic-import'],
  ['re-export', 'src/App.ts', 'export { default as icon } from "./icon.svg";', 'referenced', 'js.export'],
  ['require', 'src/App.js', 'require("./icon.svg");', 'referenced', 'js.require'],
  ['shadowed require', 'src/App.js', 'const require = () => {}; require("./icon.svg");', 'uncertain', 'js.require'],
  ['URL constructor', 'src/App.ts', 'new URL("./icon.svg", import.meta.url);', 'referenced', 'js.new-url'],
  ['shadowed URL', 'src/App.ts', 'const URL = class {}; new URL("./icon.svg", import.meta.url);', 'uncertain', 'js.new-url'],
  ['comment', 'src/App.ts', '// "./icon.svg"', 'candidate', ''],
  ['unknown literal', 'src/App.ts', 'const data = { file: "./icon.svg" };', 'uncertain', 'js.literal'],
  ['nested CSS', 'src/style/site.css', 'x { background: url("../icon.svg") }', 'referenced', 'css.url'],
  ['CSS image-set', 'src/App.css', 'x { background: image-set("icon.svg" 1x); }', 'referenced', 'css.url'],
  ['CSS local fragment', 'src/App.css', 'x { fill: url(#icon.svg) }', 'candidate', ''],
  ['HTML media', 'src/index.html', '<!doctype html><video poster="icon.svg"></video>', 'referenced', 'html.poster'],
  ['HTML srcset', 'src/index.html', '<!doctype html><img srcset="data:image/svg+xml,x 1x, icon.svg 2x">', 'referenced', 'html.srcset'],
  ['HTML style', 'src/index.html', '<!doctype html><div style="background:url(icon.svg)"></div>', 'referenced', 'css.url'],
  ['HTML external base', 'src/index.html', '<!doctype html><base href="https://example.com/"><img src="icon.svg">', 'uncertain', 'html.unsupported-base'],
  ['JSX browser path', 'src/App.tsx', '<img src="icon.svg" />;', 'uncertain', 'jsx.attribute'],
  ['Markdown image', 'src/README.md', '![icon](icon.svg)', 'referenced', 'markdown.image'],
  ['Markdown definition', 'src/README.md', '![icon][brand]\n\n[brand]: icon.svg', 'referenced', 'markdown.definition'],
  ['unused Markdown definition', 'src/README.md', '[brand]: icon.svg', 'candidate', ''],
  ['web manifest', 'src/manifest.webmanifest', '{"icons":[{"src":"icon.svg"}]}', 'referenced', 'data.string'],
  ['SVG external fragment', 'src/sprite.svg', '<svg><use href="icon.svg#glyph"/></svg>', 'referenced', 'svg.href'],
  ['SVG external entity', 'src/sprite.svg', '<!DOCTYPE svg SYSTEM "https://example.com/svg"><svg/>', 'uncertain', 'svg.unsupported-xml'],
  ['Vite query', 'src/App.ts', 'import raw from "./icon.svg?raw";', 'referenced', 'js.import'],
  ['Vite glob', 'src/App.ts', 'import.meta.glob("./*.svg");', 'referenced', 'js.glob'],
  ['unbounded sink', 'src/App.tsx', '<img src={getURL()} />;', 'uncertain', 'jsx.attribute'],
  ['case mismatch', 'src/App.ts', 'import x from "./ICON.svg";', 'uncertain', 'js.import'],
  ['percent escape', 'src/index.html', '<!doctype html><img src="%69con.svg">', 'referenced', 'html.src'],
  ['parse failure', 'src/App.ts', 'import const ???', 'uncertain', 'js.parse']
] as const;

test.each(cases)('%s', async (_name, file, source, status, evidence) => {
  await withProject({
    'src/icon.svg': svg, [file]: source,
    'package.json': '{"devDependencies":{"vite":"6.4.1"}}'
  }, async root => {
    const report = await scan({ root, duplicates: false });
    const result = report.assets.find(item => item.asset.id === 'src/icon.svg');
    expect(result?.status).toBe(status);
    if (evidence) expect(result?.evidence.map(item => item.code)).toContain(evidence);
    else expect(result?.evidence).toEqual([]);
  });
});

test('maps overlapping public URLs to the owning workspace and honors keep and closed-world policy', async () => {
  await withProject({
    'package.json': '{"workspaces":["apps/*"]}',
    'apps/one/package.json': '{"dependencies":{"vite":"6.4.1"}}',
    'apps/two/package.json': '{"dependencies":{"next":"15.5.0"}}',
    'apps/one/src/App.tsx': '<img src="/logo.svg" />;',
    'apps/one/public/logo.svg': svg,
    'apps/two/public/logo.svg': svg,
    'apps/two/public/old.svg': svg,
    'apps/two/app/opengraph-image.png': 'image',
    'unused.config.json': JSON.stringify({
      keep: [{ glob: 'apps/two/public/logo.svg', reason: 'External marketing' }],
      workspaces: [{ root: 'apps/one' }, { root: 'apps/two', closedWorldPublic: ['public/**'] }]
    })
  }, async root => {
    const report = await scan({ root });
    expect(report.complete).toBe(true);
    expect(report.assets.map(item => [item.asset.id, item.status, item.evidence[0]?.code])).toEqual([
      ['apps/one/public/logo.svg', 'referenced', 'jsx.attribute'],
      ['apps/two/app/opengraph-image.png', 'protected', 'next.metadata'],
      ['apps/two/public/logo.svg', 'protected', 'config.keep'],
      ['apps/two/public/old.svg', 'candidate', undefined]
    ]);
  });
});

test('marks unresolved framework configuration and malformed sources incomplete without executing them', async () => {
  await withProject({
    'package.json': '{"dependencies":{"vite":"6.4.1"}}',
    'vite.config.js': 'throw new Error("This file must never execute")',
    'src/data.json': '{broken',
    'src/icon.svg': svg
  }, async root => {
    const report = await scan({ root });
    expect(report.complete).toBe(false);
    expect(report.counts.candidate).toBe(0);
    expect([...new Set(report.diagnostics.map(issue => issue.code))]).toEqual(['workspace.custom-config', 'data.parse']);
  });
});

test('resolves explicit aliases, treats Vite TypeScript aliases as weak and preserves ambiguous Next mappings', async () => {
  const assets = { 'src/a/logo.svg': svg, 'src/b/logo.svg': svg };
  for (const [adapter, explicit, statuses] of [
    ['vite', true, ['referenced', 'candidate']],
    ['vite', false, ['uncertain', 'uncertain']],
    ['next', false, ['uncertain', 'uncertain']]
  ] as const) {
    await withProject({
      ...assets,
      'package.json': JSON.stringify({ dependencies: { [adapter]: '*' } }),
      'tsconfig.json': '{"extends":"./base.json"}',
      'base.json': '{"compilerOptions":{"paths":{"@/*":["src/a/*","src/b/*"]}}}',
      'src/App.ts': 'import logo from "@/logo.svg";',
      ...(explicit ? { 'unused.config.json': '{"workspaces":[{"root":".","aliases":{"@/*":"src/a/*"}}]}' } : {})
    }, async root => {
      const report = await scan({ root, duplicates: false });
      expect(report.complete).toBe(true);
      expect(report.assets.map(item => item.status)).toEqual(statuses);
    });
  }
});

test('an oversized source and an overflowing dynamic expansion prevent clean analysis', async () => {
  await withProject({
    'src/a.svg': svg,
    'src/b.svg': svg,
    'src/large.ts': ' '.repeat(2000),
    'src/App.tsx': '<img src={pickSource()} />;',
    'unused.config.json': '{"limits":{"maxSourceBytes":500,"maxPatternMatches":1}}'
  }, async root => {
    const report = await scan({ root, duplicates: false });
    expect(report.complete).toBe(false);
    expect(report.assets.map(item => item.status)).toEqual(['uncertain', 'uncertain']);
    expect(report.diagnostics.map(issue => issue.code)).toEqual(['reference.unsupported', 'source.read']);
  });
});

test('counts referenced duplicates independently of logical cleanup bytes', async () => {
  await withProject({
    'src/a.svg': svg, 'src/b.svg': svg, 'src/unreferenced.svg': svg,
    'src/main.js': 'import "./a.svg"; import "./b.svg";'
  }, async root => {
    const report = await scan({ root });
    expect(report.counts.referenced).toBe(2);
    expect(report.counts.candidate).toBe(1);
    expect(report.candidateBytes).toBe(Buffer.byteLength(svg));
    expect(report.duplicateRedundantContentBytes).toBe(2 * Buffer.byteLength(svg));
    expect(report.duplicateGroups[0]?.members).toEqual(['src/a.svg', 'src/b.svg', 'src/unreferenced.svg']);
  });
});

test('keeps shared assets reachable across workspaces', async () => {
  await withProject({
    'unused.config.json': '{"workspaces":[{"root":"apps/web"}],"sharedAssetRoots":["shared"]}',
    'shared/logo.svg': svg,
    'apps/web/src/main.ts': 'import logo from "../../../shared/logo.svg";'
  }, async root => {
    const report = await scan({ root });
    expect(report.complete).toBe(true);
    expect(report.assets[0]).toMatchObject({
      asset: { id: 'shared/logo.svg' },
      status: 'referenced',
      evidence: [{ source: { file: 'apps/web/src/main.ts' } }]
    });
  });
});

test('tracks UTF-16 source spans in CRLF files and ignores data URLs', async () => {
  const source = '// 😀\r\nconst label = "🎉"; import "./icon.svg";\r\n';
  await withProject({
    'src/main.ts': source,
    'src/icon.svg': svg,
    'src/data.svg': svg,
    'src/internal.css': 'x { background: url("data:image/svg+xml,data.svg") }'
  }, async root => {
    const report = await scan({ root, duplicates: false });
    expect(report.assets.find(item => item.asset.id === 'src/data.svg')?.status).toBe('candidate');
    expect(report.assets.find(item => item.asset.id === 'src/icon.svg')?.evidence[0]?.source).toEqual({
      file: 'src/main.ts', start: source.indexOf('"./icon.svg"'),
      end: source.indexOf('"./icon.svg"') + '"./icon.svg"'.length,
      line: 2, column: 'const label = "🎉"; import '.length + 1
    });
  });
});

test('rejects traversal outside mapped URL roots', async () => {
  await withProject({
    'package.json': '{"dependencies":{"vite":"*"}}',
    'src/main.tsx': '<img src="/%2e%2e/src/icon.svg" />;',
    'src/icon.svg': svg
  }, async root => {
    const report = await scan({ root });
    expect(report.assets[0]?.status).toBe('candidate');
    expect(report.assets[0]?.evidence).toEqual([]);
  });
});

test('resolves HTML relative URLs against a local base', async () => {
  await withProject({
    'src/index.html': '<!doctype html><base href="../assets/"><img src="logo.svg">',
    'assets/logo.svg': svg, 'src/logo.svg': svg
  }, async root => {
    const report = await scan({ root });
    expect(report.complete).toBe(true);
    expect(report.assets.map(item => [item.asset.id, item.status])).toEqual([
      ['assets/logo.svg', 'referenced'], ['src/logo.svg', 'candidate']
    ]);
  });
});

test('resolves each font-face source and CSS escapes in quoted URLs', async () => {
  await withProject({
    'src/fonts/site.woff': 'woff',
    'src/fonts/site.woff2': 'woff2',
    'src/images/with space.svg': svg,
    'src/styles/main.css': String.raw`@font-face { src: url('../fonts/site.woff2') format('woff2'), url('../fonts/site.woff') format('woff'); }
      body { background: url("../images/with\20 space.svg"); }`
  }, async root => {
    const report = await scan({ root, duplicates: false });
    expect(report.complete).toBe(true);
    expect(report.assets.map(item => [item.asset.id, item.status, item.evidence[0]?.source?.file])).toEqual([
      ['src/fonts/site.woff', 'referenced', 'src/styles/main.css'],
      ['src/fonts/site.woff2', 'referenced', 'src/styles/main.css'],
      ['src/images/with space.svg', 'referenced', 'src/styles/main.css']
    ]);
  });
});

test('rebases an inline style span to the original HTML text', async () => {
  const html = '<!doctype html>\n<div style="background:url(icon.svg)"></div>';
  await withProject({
    'index.html': html, 'icon.svg': svg
  }, async root => {
    const report = await scan({ root });
    const source = report.assets[0]?.evidence[0]?.source;
    expect(source?.line).toBe(2);
    expect(html.slice(source?.start, source?.end)).toBe('icon.svg');
  });
});

test.each([
  ['export default { experimental: { ppr: true }, images: { formats: ["image/webp"] } };', true],
  ['import type {NextConfig} from "next"; const cfg: NextConfig = {}; export default cfg;', true],
  ['export default { basePath: "/store" };', false],
  ['export default { images: { loader: "custom" } };', false],
  ['const cfg = { ...settings }; export default cfg;', false],
  ['throw new Error("must not execute"); export default {};', false]
])('Next.js static config coverage for %s', async (config, complete) => {
  await withProject({
    'package.json': '{"dependencies":{"next":"*"}}',
    'next.config.ts': config,
    'public/logo.svg': svg,
    'app/page.tsx': '<img src="/logo.svg" />;'
  }, async root => {
    const report = await scan({ root, duplicates: false });
    expect(report.complete).toBe(complete);
    expect(report.diagnostics.some(item => item.code === 'workspace.custom-config')).toBe(!complete);
  });
});

test('scans SVG 1.1 declarations without loading the external DTD', async () => {
  await withProject({
    'src/logo.svg': svg,
    'src/sprite.svg': '<?xml version="1.0" encoding="utf-8"?>\n<!-- Illustrator export 🎨 -->\n<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd">\n<svg><use href="./logo.svg#mark"/></svg>'
  }, async root => {
    const report = await scan({ root });
    expect(report.complete).toBe(true);
    const logo = report.assets.find(item => item.asset.id === 'src/logo.svg');
    expect(logo?.status).toBe('referenced');
    expect(logo?.evidence[0]?.source).toMatchObject({ line: 4, column: 11 });
  });
});

test('reads a literal Vite public directory without loading the framework or known plugins', async () => {
  await withProject({
    'package.json': '{"devDependencies":{"vite":"*"}}',
    'vite.config.ts': 'import {defineConfig as config} from "vite"; import react from "@vitejs/plugin-react"; import paths from "vite-tsconfig-paths"; export default config({publicDir:"static",base:"./",plugins:[react(),paths()]});',
    'static/logo.svg': svg,
    'static/external.svg': svg,
    'public/unused.svg': svg,
    'src/index.html': '<!doctype html><img src="/logo.svg">'
  }, async root => {
    const report = await scan({ root, duplicates: false });
    expect(report.complete).toBe(true);
    expect(report.assets.map(item => [item.asset.id, item.status])).toEqual([
      ['public/unused.svg', 'candidate'],
      ['static/external.svg', 'uncertain'],
      ['static/logo.svg', 'referenced']
    ]);
  });
});

test.each([
  'export default { publicDir: process.env.ASSET_ROOT };',
  'export default { base: "/store/" };',
  'export default { ...settings };',
  'import assets from "unknown-vite-plugin"; export default { plugins: [assets()] };',
  'import react from "@vitejs/plugin-react"; export default { plugins: [react(options)] };'
])('keeps Vite mappings uncertain for %s', async config => {
  await withProject({
    'package.json': '{"devDependencies":{"vite":"*"}}',
    'vite.config.ts': config,
    'src/screenshot.svg': svg
  }, async root => {
    const report = await scan({ root, duplicates: false });
    expect(report.complete).toBe(false);
    expect(report.assets[0]?.status).toBe('uncertain');
    expect(report.diagnostics.some(item => item.code === 'workspace.custom-config')).toBe(true);
  });
});

test('recognizes explicitly disabled Vite public serving', async () => {
  await withProject({
    'package.json': '{"devDependencies":{"vite":"*"}}',
    'vite.config.ts': 'export default { publicDir: false };',
    'public/logo.svg': svg
  }, async root => {
    const report = await scan({ root, duplicates: false });
    expect(report.complete).toBe(true);
    expect(report.assets[0]?.status).toBe('candidate');
  });
});

test('resolves absolute Vite glob patterns from the project root with literal options', async () => {
  await withProject({
    'package.json': '{"devDependencies":{"vite":"*"}}',
    'src/App.ts': 'import.meta.glob("/src/images/icon-?.svg", { eager: true, query: "?url", import: "default" });',
    'src/images/icon-a.svg': svg,
    'src/images/icon-long.svg': svg,
    'public/src/images/icon-a.svg': svg
  }, async root => {
    const report = await scan({ root, duplicates: false });
    expect(report.complete).toBe(true);
    expect(report.assets.map(item => [item.asset.id, item.status])).toEqual([
      ['public/src/images/icon-a.svg', 'uncertain'],
      ['src/images/icon-a.svg', 'referenced'],
      ['src/images/icon-long.svg', 'candidate']
    ]);
  });
});

test('retains coverage uncertainty for Vite glob options that can change the base directory', async () => {
  await withProject({
    'package.json': '{"devDependencies":{"vite":"*"}}',
    'src/App.ts': 'import.meta.glob("./*.svg", { base: "./nested" });',
    'src/nested/icon.svg': svg
  }, async root => {
    const report = await scan({ root, duplicates: false });
    expect(report.complete).toBe(false);
    expect(report.assets[0]?.status).toBe('uncertain');
    expect(report.diagnostics.some(item => item.code === 'js.glob-options')).toBe(true);
  });
});

test('resolves Vite root-relative module imports without treating JSX URLs as source imports', async () => {
  await withProject({
    'package.json': '{"devDependencies":{"vite":"*"}}',
    'src/App.tsx': 'import icon from "/src/logo.svg?url"; export default <img src="/src/other.svg" />;',
    'src/logo.svg': svg,
    'src/other.svg': svg
  }, async root => {
    const report = await scan({ root, duplicates: false });
    expect(report.complete).toBe(true);
    expect(report.assets.map(item => [item.asset.id, item.status])).toEqual([
      ['src/logo.svg', 'referenced'], ['src/other.svg', 'candidate']
    ]);
  });
});

test('keeps Vite plugin coverage uncertain for nested TypeScript or JavaScript configuration', async () => {
  await withProject({
    'package.json': '{"devDependencies":{"vite":"*"}}',
    'vite.config.ts': 'import paths from "vite-tsconfig-paths"; export default { plugins: [paths()] };',
    'src/jsconfig.json': '{"compilerOptions":{"paths":{"@/*":["./*"]}}}',
    'src/logo.svg': svg
  }, async root => {
    const report = await scan({ root, duplicates: false });
    expect(report.complete).toBe(false);
    expect(report.assets[0]?.status).toBe('uncertain');
  });
});

test('reports phase timings separately from the deterministic scan report', async () => {
  await withProject({
    'src/App.ts': 'import "./logo.svg";',
    'src/logo.svg': svg
  }, async root => {
    const phases: string[] = [];
    const report = await scan({
      root, duplicates: false,
      onPhaseTiming(phase, milliseconds) {
        phases.push(phase);
        expect(Number.isFinite(milliseconds)).toBe(true);
        expect(milliseconds).toBeGreaterThanOrEqual(0);
      }
    });
    expect(phases).toEqual(['configuration', 'inventory', 'workspaces', 'references', 'duplicates', 'classification']);
    expect(report).toEqual(await scan({ root, duplicates: false }));
  });
});

test('keeps coverage incomplete for unsupported nested CSS URL syntax', async () => {
  await withProject({
    'src/main.css': 'body { background-image: url(var(--runtime-image)); }',
    'src/icon.svg': svg
  }, async root => {
    const report = await scan({ root, duplicates: false });
    expect(report.complete).toBe(false);
    expect(report.diagnostics).toEqual([{ file: 'src/main.css', code: 'css.unsupported-url', offset: expect.any(Number) }]);
    expect(report.assets[0]?.status).toBe('uncertain');
  });
});

test('records dynamic CSS image-set expressions as expected uncertainty', async () => {
  await withProject({
    'src/main.css': 'body { background-image: image-set(var(--runtime-image) 1x); }',
    'src/icon.svg': svg
  }, async root => {
    const report = await scan({ root, duplicates: false });
    expect(report.complete).toBe(true);
    expect(report.assets[0]).toMatchObject({
      status: 'uncertain',
      evidence: [{ kind: 'pattern', code: 'css.dynamic-image-set' }]
    });
  });
});

test('reports case mismatches without claiming use or degrading unrelated candidates', async () => {
  await withProject({
    'src/App.ts': 'import "./LOGO.svg";',
    'src/logo.svg': svg,
    'src/unrelated.svg': svg
  }, async root => {
    const report = await scan({ root, duplicates: false });
    expect(report.complete).toBe(true);
    expect(report.diagnostics).toEqual([{
      code: 'reference.case-mismatch', file: 'src/App.ts', offset: 7, severity: 'warning'
    }]);
    expect(report.assets.map(item => [item.asset.id, item.status])).toEqual([
      ['src/logo.svg', 'uncertain'],
      ['src/unrelated.svg', 'candidate']
    ]);
    expect(report.assets[0]?.evidence[0]?.explanation).toBe('Reference casing differs from the asset path');
  });
});

test.each([false, true])('retains JSX background images with closed-world public policy %s', async closed => {
  await withProject({
    'package.json': '{"dependencies":{"vite":"*"}}',
    'src/App.tsx': '<main style={{ background: "url(/hero.svg) center/cover, url(relative.svg)" }} />;',
    'public/hero.svg': svg,
    'public/old.svg': svg,
    'public/relative.svg': svg,
    ...(closed ? { 'unused.config.json': '{"workspaces":[{"root":".","closedWorldPublic":["public/**"]}]}' } : {})
  }, async root => {
    const report = await scan({ root, duplicates: false });
    expect(report.complete).toBe(true);
    expect(report.assets.map(result => [result.asset.id, result.status, result.evidence[0]?.code])).toEqual([
      ['public/hero.svg', 'referenced', 'js.property'],
      ['public/old.svg', closed ? 'candidate' : 'uncertain', closed ? undefined : 'public.external-unknown'],
      ['public/relative.svg', 'uncertain', 'js.property']
    ]);
  });
});

test('unresolved JSX background shorthand is not negative evidence for public assets', async () => {
  await withProject({
    'package.json': '{"dependencies":{"vite":"*"}}',
    'src/App.tsx': '<main style={{ background: `url(${pickImage()}) center/cover` }} />;',
    'public/hero.svg': svg,
    'unused.config.json': '{"workspaces":[{"root":".","closedWorldPublic":["public/**"]}]}'
  }, async root => {
    const report = await scan({ root, duplicates: false });
    expect(report.assets[0]).toMatchObject({
      status: 'uncertain',
      evidence: [{ code: 'js.property', kind: 'pattern' }]
    });
  });
});
