#!/usr/bin/env bash
set -eu
bench_dir=$(cd -- "$(dirname -- "$0")" && pwd)
destination=${1:?Pass a directory for public checkouts}
mkdir -p "$destination"
node --input-type=module -e 'import {readFileSync} from "node:fs";
const {repositories}=JSON.parse(readFileSync(process.argv[1],"utf8"));
for (const {repo,commit} of repositories) {
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo) || !/^[0-9a-f]{40}$/.test(commit)) throw new Error("Invalid benchmark input");
  console.log(repo,commit);
}' "$bench_dir/manifest.json" | while read -r repo commit; do
  path="$destination/${repo//\//--}"
  if test -d "$path/.git" && test "$(git -C "$path" rev-parse HEAD 2>/dev/null)" = "$commit"; then
    continue
  fi
  mkdir -p "$path"
  git -C "$path" init --quiet
  git -C "$path" -c fetch.recurseSubmodules=false fetch --quiet --depth=1 "https://github.com/$repo.git" "$commit"
  git -C "$path" -c advice.detachedHead=false checkout --quiet --detach FETCH_HEAD
done
