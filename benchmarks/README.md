# Benchmarks

Install the pinned comparison tools in this directory with
`npm ci --prefix benchmarks --ignore-scripts`. Run `bash benchmarks/compare.sh`
to compare them on the same temporary copy of the Vite demo. The script uses
each tool's reporting command and gives Knip explicit entry and project patterns.

Initial observations on Linux with Node 26.13.0:

| Tool | License | Result on the six-asset demo |
| --- | --- | --- |
| assets-tracker 1.0.2 | MIT | Reported both labeled candidates and two public assets with unknown use |
| find-unused-images 1.2.0 | ISC | Default settings inventoried zero demo images |
| Knip 6.54.0 | ISC | The configured unused-files report was empty |

See `results/demo-competitors.txt` for the captured output. This single fixture
cannot support a precision or superiority claim. The competitor corpus still
needs cases for fonts, framework conventions, and malformed input.

Run `npm run build` then `node benchmarks/runner.mjs` for the synthetic reference
benchmark. The generated corpus has 10,000 source files and 1,000 assets. The
runner measures five consecutive scans in one process by default. Later scans
can benefit from the OS file cache.

Run `node benchmarks/duplicates.mjs` to measure hashing and byte verification
on 1 GB of logically sized, zero-filled duplicate data. This corpus uses sparse
files where supported, so its timing does not represent storage-bound video
workloads. Results from the local runs are in `results/`.

Fetch the immutable checkouts with `bash benchmarks/fetch.sh /tmp/unused-corpus`
and run `node benchmarks/real.mjs /tmp/unused-corpus`. The repository list
and scan scopes are in `manifest.json`. This command scans source without
installing or running the projects.

The runner accepts an optional third argument with independently reviewed
labels. The JSON maps repository names to objects whose keys are scope-relative
asset paths. Label values are `unused`, `retained`, or `unknown`. Keep the
reviewer's evidence with the labels. An unscored run reports coverage and counts
without assigning precision or recall.

The latest ten-project run inventoried 580 assets and completed analysis in six
scopes. It produced zero candidates and left 371 assets uncertain. The JSON
report includes per-project diagnostics. These results establish the current
coverage gap and do not satisfy the public-preview scoring gate.

The extended competitor fixture adds a Next.js metadata icon, a referenced and
an unreferenced font, and malformed JSON. Assets Tracker recognized the font
reference and reported the old font, but also reported the metadata icon.
Find Unused Images warned about malformed JSON and exited successfully. Knip's
configured unused-file report listed no findings.

To compare the three competitors on the two complete static-site scopes, run
`bash benchmarks/compare.sh --real /tmp/unused-corpus`. The script stages copies
of the pinned HTML/CSS output and supplies a JavaScript entry to Knip. All
three tools exited successfully. Assets Tracker and Knip reported no findings,
and Find Unused Images reported inventorying zero images. See
`results/real-competitors.txt`.

The benchmark checks each checkout's exact commit and cleanliness before scanning.
A TSV review worksheet can also be passed as the third argument. Leave judgments
blank until reviewed and include the supporting evidence for each `unused` or
`retained` judgment. The runner rejects judgments for another revision. Labels in
incomplete scopes are tallied separately. Candidates with missing or unknown
judgments are reported separately from judged precision.
