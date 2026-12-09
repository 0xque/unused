# Architecture

Inventory determines the scan scope and collects regular files. Workspace
discovery reads package metadata and applies explicit mapping overrides.
Extractors receive source text and produce reference values with locations.
The resolver compares those references against indexed asset paths in context.

Classification uses evidence in this order: resolved references, protection,
then uncertainty. The duplicate analyzer buckets assets by file length, hashes
matching size buckets, and verifies content by comparing bytes. Baselines record
reviewed finding identities, and the CLI applies policy after analysis.

Inventory uses Node filesystem iteration and Git path listing with Picomatch
for filters. This keeps traversal bounds and symlink handling in the same
inventory code.
