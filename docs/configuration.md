# Configuration

Place `unused.config.json` or `unused.config.jsonc` at the scan root. Select a
different root-relative file with `--config`. The configuration schema is in
`schema/unused.schema.json`.

```json
{
  "version": 1,
  "exclude": ["**/vendor/**"],
  "keep": [{"glob": "public/brand/**", "reason": "External marketing links"}],
  "workspaces": [{
    "root": ".",
    "adapter": "vite",
    "publicRoots": [{"directory": "public", "urlPrefix": "/"}],
    "aliases": {"@/*": "src/*"}
  }]
}
```

Asset include and exclude filters change the inventory targets. The top-level
exclude filter also changes the source scope. Public assets default to uncertain
when local references are absent. Use `closedWorldPublic` only where a workspace
owns every consumer of a public directory.

For pnpm projects, supply explicit workspace roots. Unused detects the workspace
file and reports incomplete workspace discovery until roots are configured.
