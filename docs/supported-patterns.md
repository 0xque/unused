# Supported patterns

| Source | Reference contexts |
| --- | --- |
| JavaScript and TypeScript | Asset imports, re-exports, dynamic imports, recognized `require` and `new URL`, JSX URL attributes and inline background URLs, Vite globs |
| CSS | Declaration URLs, fonts, image sets, stylesheet imports |
| HTML | Media attributes, responsive image lists, image metadata, inline CSS and JavaScript |
| Markdown | Links, images, used definitions, inline HTML |
| JSON and JSONC | Manifest icons, configured URL properties, weak path-like strings |
| SVG | Image and use references, external fragments, inline styles |

Aliases declared in Unused configuration are relative to their workspace.
Public URLs resolve against the longest configured URL prefix in the owning
workspace. CSS relative URLs resolve from the stylesheet directory. Relative JSX
URLs depend on the browser route and provide uncertainty evidence.

Literal JSX inline styles such as `style={{ background: 'url(/hero.svg) center/cover' }}`
use the CSS URL parser, including multiple background layers and image sets.
Unresolved inline background expressions add uncertainty rather than implying
that an asset is safe to remove.

Vite asset import queries follow the default convention. A Vite glob that begins
with `/` resolves from the workspace root. Literal `eager`, `import`, and
`query` options preserve glob matching. Options that can change the search
base leave coverage uncertain.

Unused recognizes literal Vite `publicDir` overrides and a restricted
set of Vite and Next.js configuration options. The Vite subset includes
optionless React and TypeScript-path plugins. Unused reads their declarations
without loading the plugins. Other framework configuration requires explicit
mappings. Next.js metadata under `app/` and `src/app/` receives convention
protection. Inline base URLs and unsupported source dialects can make a scan
incomplete.

In CSS, runtime substitutions used as `image-set()` candidates add uncertainty
within the affected workspace. Unsupported nested `url()` syntax produces a
coverage diagnostic.
