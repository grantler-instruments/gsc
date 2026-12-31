#!/usr/bin/env bash
# Check that every ELF file in an AppImage resolves its shared libraries on the
# current system (run inside distro containers in CI), and that libwayland comes
# from the host rather than from the AppImage.
#
# This proves the libraries load without needing a display; it does not
# replace a real launch test.
#
# Usage: check-appimage-libs.sh <path/to/App.AppImage>
#
# Missing libraries fail the check, except inside GStreamer plugin directories:
# plugins are loaded on demand, and a missing optional dependency there only
# disables that one plugin, so it is reported as a warning.
set -euo pipefail

APPIMAGE=${1:?usage: check-appimage-libs.sh <AppImage>}
APPIMAGE=$(realpath "$APPIMAGE")
chmod +x "$APPIMAGE"

if [[ -r /etc/os-release ]]; then
  # shellcheck disable=SC1091
  . /etc/os-release
  echo "Distro: ${PRETTY_NAME:-unknown}"
fi
echo "glibc: $(ldd --version | head -1)"

WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT
# The type2 runtime is static and --appimage-extract needs no FUSE.
(cd "$WORK" && "$APPIMAGE" --appimage-extract >/dev/null)
ROOT="$WORK/squashfs-root"

is_elf() {
  [[ -f "$1" && ! -L "$1" ]] || return 1
  local magic
  magic=$(head -c 4 "$1" | tail -c 3 2>/dev/null) || return 1
  [[ "$magic" == "ELF" ]]
}

failures=0
warnings=0
checked=0

while IFS= read -r -d '' f; do
  is_elf "$f" || continue
  checked=$((checked + 1))
  rel=${f#"$ROOT"/}
  out=$(ldd "$f" 2>&1 || true)
  # "not a dynamic executable" (static binaries, e.g. the AppImage runtime) is fine.
  if grep -q "not a dynamic executable\|statically linked" <<<"$out"; then
    continue
  fi
  problems=$(grep -E "not found|version .* not found" <<<"$out" || true)
  [[ -z "$problems" ]] && continue
  if [[ "$rel" == *"/gstreamer-1.0/"* ]]; then
    warnings=$((warnings + 1))
    echo "WARN  $rel"
  else
    failures=$((failures + 1))
    echo "FAIL  $rel"
  fi
  sed 's/^/        /' <<<"$problems"
done < <(find "$ROOT" -type f -print0)

echo "Checked $checked ELF files: $failures failing, $warnings warnings (GStreamer plugins)."

# libwayland must come from the host, never from the AppImage.
if compgen -G "$ROOT/usr/lib/libwayland-*" >/dev/null; then
  echo "FAIL  AppImage still bundles libwayland:" >&2
  ls "$ROOT"/usr/lib/libwayland-* >&2
  failures=$((failures + 1))
fi

# Find the app binary (the one AppRun launches) and show where libwayland and
# EGL resolve from.
mapfile -t bins < <(find "$ROOT/usr/bin" -maxdepth 1 -type f -perm -u+x 2>/dev/null)
for b in "${bins[@]}"; do
  is_elf "$b" || continue
  echo "Library resolution for usr/bin/$(basename "$b"):"
  resolved=$(ldd "$b" 2>&1 || true)
  grep -E "libwayland|libEGL|libgtk-3|libwebkit2gtk" <<<"$resolved" | sed 's/^/  /' || true
  wayland_line=$(grep -E "libwayland-client" <<<"$resolved" || true)
  if [[ "$wayland_line" == *"$ROOT"* ]]; then
    echo "FAIL  libwayland-client resolves inside the AppImage" >&2
    failures=$((failures + 1))
  fi
done

if ((failures > 0)); then
  echo "AppImage library check failed on ${PRETTY_NAME:-this system}." >&2
  exit 1
fi
echo "AppImage library check passed on ${PRETTY_NAME:-this system}."
