# Report schema

JSON commands produce one document. The version 1 schema is
`schema/report.schema.json`. The report includes scope, classification,
diagnostics, and separate logical byte totals for cleanup candidates and duplicate
content. A partial scan sets `complete` to false and exits with code 3.

Asset and source paths use repository-relative POSIX separators and retain their
original spelling. A source span stores zero-based UTF-16 offsets with an exclusive
end, plus a one-based line and column. Evidence kinds describe what the scanner
observed, including positive references, possible matches, explicit policy,
framework conventions, and coverage issues.

A `why` response contains the selected asset and its evidence. A `duplicates`
response contains exact duplicate groups. A `check` response adds the findings
absent from the selected baseline.

The `why` report includes the inspected scope and source-file count. The scope
records the inventory mode, configured exclusions, and workspace adapters.

Programmatic scans accept an optional `onPhaseTiming(phase, milliseconds)`
callback. Timing measurements stay outside the deterministic report and baseline
fingerprint. The benchmark runners record them alongside total duration and
peak process memory.

A casing mismatch produces a warning and weak evidence for the plausible
asset. Warnings leave unrelated classifications and the report's completeness
unchanged.
