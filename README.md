# Unused

Unused finds frontend assets that may be ready for cleanup. It explains which
files are referenced, protected by a convention or policy, or uncertain. It
also reports exact duplicate content.

The package is an unreleased preview. Build and try it with Node.js 22 or newer.

```sh
npm ci
npm run build
node dist/cli.js scan --root tests/fixtures/vite-demo
node dist/cli.js why src/assets/logo.svg --root tests/fixtures/vite-demo
node dist/cli.js duplicates --root tests/fixtures/vite-demo
```

The demo has six assets. Its two candidates are an old icon and a duplicate
copy of the imported logo. The public logo shares the same basename as the
imported file and remains uncertain, along with the share card and dynamic avatar.

| Command | Purpose |
| --- | --- |
| `scan` | Classify every inventoried asset |
| `why PATH` | Show evidence for one asset |
| `duplicates` | Show groups of byte-identical assets |
| `check` | Apply an optional candidate or duplicate policy |
| `baseline create --out FILE` | Write reviewed findings for later checks |
| `baseline show FILE` | Read a baseline |

Use `--format json` for structured output. Review each candidate before
removing it. The scanner runs locally and scan commands leave the target
project unchanged.

- [Supported patterns](docs/supported-patterns.md)
- [Configuration](docs/configuration.md)
- [CI and baselines](docs/ci.md)
- [Report format](docs/report-schema.md)
- [Limitations](docs/limitations.md)
- [Benchmarks](benchmarks/README.md)
- [Contributing](CONTRIBUTING.md)
