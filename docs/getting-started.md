# Getting started

Build the local package with Node.js 22 or newer.

```sh
npm ci
npm run build
node dist/cli.js scan --root tests/fixtures/vite-demo
node dist/cli.js why src/assets/logo.svg --root tests/fixtures/vite-demo
node dist/cli.js duplicates --root tests/fixtures/vite-demo
```

The demo has two cleanup candidates, three uncertain public assets, one
referenced source asset, and one exact duplicate group. The source logo and the
public logo have the same basename. The import resolves to the source logo.

Use `--format json` for machine-readable output. Review every candidate before
removing it. Candidate bytes are sums of file lengths. Duplicate bytes can overlap
with candidate bytes, and neither figure measures deployment size.

## Before and after

The first scan of a disposable copy reports two candidates.

```text
9 source files · 6 assets · 1 workspace
2 candidates · 3 uncertain · 0 protected · 1 referenced
209 B candidate file lengths
1 exact duplicate group · 105 B redundant content
uncertain  public/avatars/12.svg  107 B  Possible asset reference
uncertain  public/logo.svg  106 B  External URL use is unknown
uncertain  public/share-card.svg  107 B  External URL use is unknown
candidate  src/assets/logo-copy.svg  105 B
candidate  src/assets/old.svg  104 B
src/assets/logo-copy.svg = src/assets/logo.svg · 105 B each
No files changed.
```

The avatar stays uncertain because its path is assembled at runtime and it is publicly served.

```text
public/avatars/12.svg · uncertain
jsx.attribute  Possible asset reference (src/App.tsx:4:40)
public.external-unknown  External URL use is unknown
Workspace . · vite · filesystem
```

After manually removing the two reviewed candidates from the copy, the next scan preserves the referenced logo and the uncertain public assets.

```text
7 source files · 4 assets · 1 workspace
0 candidates · 3 uncertain · 0 protected · 1 referenced
0 B candidate file lengths
0 exact duplicate groups · 0 B redundant content
uncertain  public/avatars/12.svg  107 B  Possible asset reference
uncertain  public/logo.svg  106 B  External URL use is unknown
uncertain  public/share-card.svg  107 B  External URL use is unknown
No files changed.
```
