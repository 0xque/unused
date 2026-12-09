# Preview release checks

The local CLI is experimental while the public-preview gates are open.

| Check | Evidence |
| --- | --- |
| Reference and protection scenarios 01–45 | `tests/integration/scan.test.ts`, `extraction.test.ts`, `resolution.test.ts`, `inventory.test.ts`, and the demo CLI test |
| Duplicate scenarios 46–51 | `tests/integration/duplicates.test.ts`, `scan.test.ts`, the demo duplicate pair, and the 1 GB synthetic duplicate benchmark |
| CLI and package scenarios 52–60 | `tests/cli/demo.test.ts`, `tests/cli/cancellation.test.ts`, the schema parity test, and `npm run test:pack` |
| Synthetic scanner performance | `benchmarks/results/synthetic-reference.json` |
| Real-repository observations and comparison | `benchmarks/manifest.json`, `benchmarks/results/real-unreviewed.json`, and the fixture comparison output |
| Real precision and recall | Pending independent review of at least 50 known unused assets and 100 known retained assets |
| Supported runtime and OS matrix | Linux exercised locally. The Windows Node 22.23.5 npm shim installed and scanned through Wine 11.21. Native macOS and Windows jobs are configured in `.github/workflows/ci.yml` |
| npm name | Public registry returned HTTP 404 for `@0xque/unused`. Scope ownership and publisher access require verification by the project owner |
| Executable name | The unscoped npm package `unused@0.2.2` also declares an `unused` executable. The smoke test verifies our shim in an isolated install |

The signal-during-read process test uses Linux process file descriptors to
observe an in-flight asset read before sending SIGINT. It is skipped on other
platforms. Windows also skips the control-character filename and symlink
creation cases. Release authorization is required before tagging or publishing.

The package smoke test checks that the tarball contains both versioned schemas,
the executable, the API entry point, and the license. It installs that tarball in
a temporary project and checks the executable against a separate scan target.

The current lockfile records 81 production dependency entries. The declared
licenses are MIT, BSD-2-Clause, ISC, BSD-3-Clause, and Apache-2.0. The local npm
audit reported zero advisories. The inspected 55-file tarball contained no
matches for the private-key, GitHub token, npm token, or AWS access-key patterns
checked. Repeat both checks against the release candidate before publishing.

Once the release gates pass, record the exact Git revision and npm tarball
integrity alongside the release notes. Verify the npm scope and trusted
publisher setup before publishing the reviewed artifact with provenance.

The CI actions are pinned to release commits and the workflow passed local
Actionlint validation. The Git regression tests compare repository bytes and
status before and after scanning. A separate test confirms that inventory
leaves a configured Git filesystem-monitor hook uncalled.
