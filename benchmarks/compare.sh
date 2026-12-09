#!/usr/bin/env bash
set -eu
bench_dir=$(cd -- "$(dirname -- "$0")" && pwd)
fixture_dir="$bench_dir/../tests/fixtures/vite-demo"
temp_dir=$(mktemp -d)
trap 'rm -rf -- "$temp_dir"' EXIT
compare() {
  for tool in assets-tracker find-unused-images knip; do
    status=0
    case "$tool" in
      assets-tracker) "$bench_dir/node_modules/.bin/$tool" scan || status=$? ;;
      find-unused-images) "$bench_dir/node_modules/.bin/$tool" || status=$? ;;
      knip) "$bench_dir/node_modules/.bin/$tool" --no-progress --include files || status=$? ;;
    esac
    printf '\n%s exit %s\n' "$tool" "$status"
  done
}

if test "${1:-}" = "--real"; then
  checkouts=$(cd -- "${2:?Pass the pinned checkouts directory}" && pwd)
  for project in StartBootstrap--startbootstrap-agency StartBootstrap--startbootstrap-clean-blog; do
    mkdir "$temp_dir/$project"
    cp -R -- "$checkouts/$project/dist/." "$temp_dir/$project/"
    cd -- "$temp_dir/$project"
    printf '%s\n' '{"private":true}' > package.json
    printf '%s\n' '{"entry":["js/scripts.js"],"project":["**/*"]}' > knip.json
    printf '\n%s dist\n' "$project"
    compare
  done
  exit 0
fi

cp -R -- "$fixture_dir/." "$temp_dir/"
cd -- "$temp_dir"
printf '%s\n' '{"entry":["src/App.tsx"],"project":["src/**/*","public/**/*","app/**/*"]}' > knip.json

printf 'Vite demo\n'
compare

mkdir -p app src/fonts
printf '%s\n' '{"private":true,"dependencies":{"next":"15.5.0"}}' > package.json
cp src/assets/logo.svg app/icon.svg
printf 'font fixture' > src/fonts/live.woff2
printf 'old fixture' > src/fonts/old.woff2
printf '%s\n' '@font-face { font-family: live; src: url("./fonts/live.woff2") }' > src/style.css
printf '%s\n' '{invalid' > src/broken.json
printf '\nExtended Next.js fixture with a font pair and malformed input\n'
compare
