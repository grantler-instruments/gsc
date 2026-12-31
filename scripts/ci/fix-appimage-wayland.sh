#!/usr/bin/env bash
# Move the bundled libwayland-* libraries out of the Tauri AppImage's library
# path, add a fallback hook, and repack it.
#
# Why: linuxdeploy copies the build machine's (Ubuntu 24.04) libwayland-client,
# -cursor, -egl and -server into usr/lib. libEGL/Mesa is never bundled and always
# comes from the host, so on newer distros host Mesa ends up loading the older
# bundled libwayland and the app aborts on launch with
#   "Could not create default EGL display: EGL_BAD_PARAMETER. Aborting..."
# (X11/XWayland included). libwayland is ABI-stable, so the host copy is the
# right one. The .deb/.rpm already use the host libwayland and are unaffected.
#
# The libraries are not deleted: WebKitGTK links libwayland-server, which
# X11-only systems may lack. Each one moves to usr/lib/wayland-fallback/<soname>/
# and the AppRun hook appimage-wayland-fallback.sh puts it on LD_LIBRARY_PATH
# only when the host does not have that library.
#
# The repacked AppImage replaces the original in the bundle directory.
#
# Optional env:
#   RELEASE_TAG  - if set, upload the repacked AppImage to this GitHub release
#                  (gh release upload --clobber; needs GH_TOKEN)
#
# Note: there is no updater, so nothing is re-signed. If the Tauri updater is
# added later, the AppImage must be re-signed after this step.
set -euo pipefail

# Pinned tagged releases (not "continuous"), verified by checksum.
APPIMAGETOOL_URL="https://github.com/AppImage/appimagetool/releases/download/1.9.1/appimagetool-x86_64.AppImage"
APPIMAGETOOL_SHA256="ed4ce84f0d9caff66f50bcca6ff6f35aae54ce8135408b3fa33abfc3cb384eb0"
RUNTIME_URL="https://github.com/AppImage/type2-runtime/releases/download/20251108/runtime-x86_64"
RUNTIME_SHA256="2fca8b443c92510f1483a883f60061ad09b46b978b2631c807cd873a47ec260d"

BUNDLE_DIR="src-tauri/target/release/bundle/appimage"
SCRIPT_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)

shopt -s nullglob
images=("$BUNDLE_DIR"/*.AppImage)
shopt -u nullglob
if ((${#images[@]} != 1)); then
  echo "Expected exactly one AppImage in $BUNDLE_DIR, found ${#images[@]}" >&2
  exit 1
fi
APPIMAGE=$(realpath "${images[0]}")
echo "AppImage: $APPIMAGE"

WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT

curl -fsSL -o "$WORK/appimagetool" "$APPIMAGETOOL_URL"
curl -fsSL -o "$WORK/runtime" "$RUNTIME_URL"
(
  cd "$WORK"
  printf '%s  appimagetool\n%s  runtime\n' "$APPIMAGETOOL_SHA256" "$RUNTIME_SHA256" | sha256sum -c -
)
chmod +x "$WORK/appimagetool"

# --appimage-extract needs no FUSE.
(cd "$WORK" && "$APPIMAGE" --appimage-extract >/dev/null)
ROOT="$WORK/squashfs-root"

shopt -s nullglob
wayland_libs=("$ROOT"/usr/lib/libwayland-*.so*)
shopt -u nullglob
if ((${#wayland_libs[@]} == 0)); then
  # Fail loudly: if linuxdeploy/Tauri stopped bundling them, this step should be
  # revisited rather than silently doing nothing.
  echo "No usr/lib/libwayland-*.so* found in the AppImage; nothing to strip." >&2
  echo "Check whether this step is still needed." >&2
  exit 1
fi
echo "Moving bundled libwayland to usr/lib/wayland-fallback:"
for lib in "${wayland_libs[@]}"; do
  name=$(basename "$lib")
  echo "  $name"
  mkdir -p "$ROOT/usr/lib/wayland-fallback/$name"
  mv "$lib" "$ROOT/usr/lib/wayland-fallback/$name/$name"
done

# Install the fallback hook and source it from AppRun right before the exec.
HOOK_NAME="wayland-fallback.sh"
install -m 0755 "$SCRIPT_DIR/appimage-wayland-fallback.sh" "$ROOT/apprun-hooks/$HOOK_NAME"
EXEC_LINE='exec "$this_dir"/AppRun.wrapped "$@"'
if [[ $(grep -cxF "$EXEC_LINE" "$ROOT/AppRun") != 1 ]]; then
  echo "AppRun does not have the expected exec line; cannot add the hook:" >&2
  cat "$ROOT/AppRun" >&2
  exit 1
fi
HOOK_LINE="source \"\$this_dir\"/apprun-hooks/\"$HOOK_NAME\""
awk -v exec_line="$EXEC_LINE" -v hook_line="$HOOK_LINE" \
  '$0 == exec_line { print hook_line; print "" } { print }' \
  "$ROOT/AppRun" >"$WORK/AppRun.new"
install -m 0755 "$WORK/AppRun.new" "$ROOT/AppRun"
echo "AppRun:"
sed 's/^/  /' "$ROOT/AppRun"

# Rebuild in place of the original. --appimage-extract-and-run: no FUSE on runners.
OUT="$WORK/out.AppImage"
ARCH=x86_64 "$WORK/appimagetool" --appimage-extract-and-run \
  --runtime-file "$WORK/runtime" \
  "$ROOT" "$OUT"

# Sanity check: the new image extracts, has no libwayland left in usr/lib, and
# AppRun sources the hook.
mkdir "$WORK/verify"
(cd "$WORK/verify" && "$OUT" --appimage-extract >/dev/null)
if compgen -G "$WORK/verify/squashfs-root/usr/lib/libwayland-*" >/dev/null; then
  echo "Repacked AppImage still contains libwayland" >&2
  exit 1
fi
if [[ ! -x "$WORK/verify/squashfs-root/AppRun" ]]; then
  echo "Repacked AppImage has no executable AppRun" >&2
  exit 1
fi
if ! grep -qF "$HOOK_NAME" "$WORK/verify/squashfs-root/AppRun"; then
  echo "Repacked AppRun does not source $HOOK_NAME" >&2
  exit 1
fi

install -m 0755 "$OUT" "$APPIMAGE"
echo "Repacked: $APPIMAGE ($(du -h "$APPIMAGE" | cut -f1))"

if [[ -n "${RELEASE_TAG:-}" ]]; then
  # GitHub stores spaces in asset names as dots ("Grantler Stage Control_..." ->
  # "Grantler.Stage.Control_..."). Upload under the stored name so --clobber
  # replaces the asset tauri-action uploaded instead of failing on a name clash.
  ASSET_NAME=$(basename "$APPIMAGE" | tr ' ' '.')
  UPLOAD_DIR="$WORK/upload"
  mkdir "$UPLOAD_DIR"
  cp "$APPIMAGE" "$UPLOAD_DIR/$ASSET_NAME"
  echo "Uploading $ASSET_NAME to release $RELEASE_TAG"
  gh release upload "$RELEASE_TAG" "$UPLOAD_DIR/$ASSET_NAME" --clobber
fi
