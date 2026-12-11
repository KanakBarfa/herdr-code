#!/usr/bin/env bash
# Install the Herdr Code mods into a Herdr config directory.
set -euo pipefail

mode=copy
force=0

usage() {
  cat <<'EOF'
Usage: ./install.sh [--copy | --link] [--force]

  --copy    copy the mods (default)
  --link    symlink the mods, so `git pull` updates the live mods
  --force   replace an existing mod directory of the same name

Environment:
  HERDR_CONFIG   Herdr config directory (default: ${XDG_CONFIG_HOME:-$HOME/.config}/herdr-app)
                 The mods are installed into "$HERDR_CONFIG/mods".
EOF
}

for arg in "$@"; do
  case "$arg" in
    --copy) mode=copy ;;
    --link) mode=link ;;
    --force) force=1 ;;
    -h|--help) usage; exit 0 ;;
    *) echo "install.sh: unknown option: $arg" >&2; usage >&2; exit 2 ;;
  esac
done

repo=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
config=${HERDR_CONFIG:-${XDG_CONFIG_HOME:-$HOME/.config}/herdr-app}
dest="$config/mods"

if [ ! -d "$repo/mods/code" ]; then
  echo "install.sh: run this from a checkout of the repository (mods/code is missing)" >&2
  exit 1
fi

mkdir -p "$dest"

for src in "$repo"/mods/*; do
  [ -d "$src" ] || continue
  name=$(basename "$src")
  target="$dest/$name"

  if [ -L "$target" ] && [ "$(readlink -- "$target")" = "$src" ]; then
    echo "already linked: $target"
    continue
  fi
  if [ -e "$target" ] || [ -L "$target" ]; then
    if [ "$force" -ne 1 ]; then
      echo "exists, skipped: $target (use --force to replace it)" >&2
      continue
    fi
    rm -rf -- "$target"
  fi

  if [ "$mode" = link ]; then
    ln -s -- "$src" "$target"
    echo "linked: $target -> $src"
  else
    cp -R -- "$src" "$target"
    echo "copied: $target"
  fi
done

cat <<EOF

Installed into: $dest

Next:
  1. Merge examples/keys.json into $config/keys.json.
  2. Optional: use the tab bar with the Code row in the + menu. See README.md and
     examples/layout-tabs.json.
  3. Restart or reload Herdr, then check the main mod:
       herdr-app check "$dest/code"
EOF
