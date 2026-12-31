#!/usr/bin/env bash
# Check that the AppImage's binaries resolve their shared libraries on the
# current system (run inside distro containers in CI), with libwayland coming
# from the host where the host has it.
#
# This proves the libraries load without needing a display; it does not
# replace a real launch test.
#
# Usage: check-appimage-libs.sh <path/to/App.AppImage>
#
# Required (failures fail the check):
#   - usr/bin/* (ldd resolves their whole dependency tree)
#   - the WebKit helper processes (WebKitWebProcess, WebKitNetworkProcess, ...)
# Reported as warnings: everything else (GStreamer plugins, gdk-pixbuf loaders,
# GIO/GTK modules, and bundled libraries only those load). They are loaded on
# demand, and a missing optional dependency only disables that one module.
#
# The environment AppRun sets up is reproduced: the wayland-fallback hook is
# sourced, so libwayland the host lacks resolves from the AppImage's fallback.
set -euo pipefail

APPIMAGE=${1:?usage: check-appimage-libs.sh <AppImage>}
APPIMAGE=$(realpath "$APPIMAGE")
chmod +x "$APPIMAGE"

if [[ -r /etc/os-release ]]; then
  # shellcheck disable=SC1091
  . /etc/os-release
fi
DISTRO=${PRETTY_NAME:-this system}
echo "Distro: $DISTRO"
echo "glibc: $(ldd --version | head -1)"

WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT
# The type2 runtime is static and --appimage-extract needs no FUSE.
(cd "$WORK" && "$APPIMAGE" --appimage-extract >/dev/null)
ROOT="$WORK/squashfs-root"

failures=0
fail() {
  echo "FAIL  $*" >&2
  failures=$((failures + 1))
}

# --- Structure -------------------------------------------------------------

if compgen -G "$ROOT/usr/lib/libwayland-*" >/dev/null; then
  fail "AppImage still bundles libwayland in usr/lib:"
  ls "$ROOT"/usr/lib/libwayland-* >&2
fi
HOOK="$ROOT/apprun-hooks/wayland-fallback.sh"
if [[ ! -f "$HOOK" ]]; then
  fail "apprun-hooks/wayland-fallback.sh is missing"
elif ! grep -qF "wayland-fallback.sh" "$ROOT/AppRun"; then
  fail "AppRun does not source wayland-fallback.sh"
fi

# --- Reproduce AppRun's library environment --------------------------------

unset LD_LIBRARY_PATH
if [[ -f "$HOOK" ]]; then
  # shellcheck disable=SC1090
  APPDIR="$ROOT" this_dir="$ROOT" source "$HOOK"
fi
echo "LD_LIBRARY_PATH after hook: ${LD_LIBRARY_PATH:-<unset>}"
APP_LD_PATH=${LD_LIBRARY_PATH:-}
# Modules and helpers outside usr/lib have RUNPATH $ORIGIN, which points at
# their own directory; their bundled dependencies live in usr/lib.
MODULE_LD_PATH="${APP_LD_PATH:+$APP_LD_PATH:}$ROOT/usr/lib"

is_elf() {
  [[ -f "$1" && ! -L "$1" ]] || return 1
  local magic
  magic=$(head -c 4 "$1" | tail -c 3 2>/dev/null) || return 1
  [[ "$magic" == "ELF" ]]
}

# Print ldd problems for $2 using LD_LIBRARY_PATH=$1; empty when all resolve.
ldd_problems() {
  local out
  out=$(LD_LIBRARY_PATH="$1" ldd "$2" 2>&1 || true)
  if grep -q "not a dynamic executable\|statically linked" <<<"$out"; then
    return 0
  fi
  grep -E "not found" <<<"$out" || true
}

# --- Required: app binaries and WebKit helpers ------------------------------

required=()
while IFS= read -r -d '' f; do
  is_elf "$f" && required+=("$f")
done < <(find "$ROOT/usr/bin" -maxdepth 1 -type f -print0)
while IFS= read -r -d '' f; do
  is_elf "$f" && required+=("$f")
done < <(find "$ROOT/usr/lib" -path "*/webkit2gtk-4.1/*" -type f -print0)

if ((${#required[@]} == 0)); then
  fail "no binaries found in usr/bin"
fi

for f in "${required[@]}"; do
  rel=${f#"$ROOT"/}
  if [[ "$rel" == usr/bin/* ]]; then
    ld_path=$APP_LD_PATH
  else
    ld_path=$MODULE_LD_PATH
  fi
  problems=$(ldd_problems "$ld_path" "$f")
  if [[ -n "$problems" ]]; then
    fail "$rel"
    sed 's/^/        /' <<<"$problems" >&2
  else
    echo "ok    $rel"
  fi
done

# --- Optional: everything else ---------------------------------------------

warnings=0
checked=0
while IFS= read -r -d '' f; do
  is_elf "$f" || continue
  checked=$((checked + 1))
  problems=$(ldd_problems "$MODULE_LD_PATH" "$f")
  [[ -z "$problems" ]] && continue
  warnings=$((warnings + 1))
  echo "WARN  ${f#"$ROOT"/}"
  sed 's/^/        /' <<<"$problems"
done < <(find "$ROOT" -type f -not -path "$ROOT/usr/bin/*" -not -path "*/webkit2gtk-4.1/*" -print0)
echo "Optional: $checked ELF files checked, $warnings with unresolved optional dependencies."

# --- Where libwayland and EGL come from --------------------------------------

for f in "${required[@]}"; do
  [[ "${f#"$ROOT"/}" == usr/bin/* ]] || continue
  echo "Library resolution for ${f#"$ROOT"/}:"
  resolved=$(LD_LIBRARY_PATH="$APP_LD_PATH" ldd "$f" 2>&1 || true)
  grep -E "libwayland|libEGL|libgtk-3|libwebkit2gtk" <<<"$resolved" | sed 's/^/  /' || true
  # libwayland-client must come from the host: every system with Mesa EGL has
  # it, and the old bundled copy is what breaks EGL.
  client_line=$(grep -E "libwayland-client" <<<"$resolved" || true)
  if [[ "$client_line" == *"$ROOT"* ]]; then
    fail "libwayland-client resolves inside the AppImage (host copy expected)"
  fi
done

if ((failures > 0)); then
  echo "AppImage library check failed on $DISTRO ($failures failures)." >&2
  exit 1
fi
echo "AppImage library check passed on $DISTRO."
