#! /usr/bin/env bash
# AppRun hook, installed into the AppImage by scripts/ci/fix-appimage-wayland.sh.
#
# The bundled libwayland-* libraries are moved out of usr/lib, because an old
# bundled copy breaks the host's Mesa EGL ("Could not create default EGL
# display"). The host's copy is used whenever it exists. Only a library the
# host lacks (typically libwayland-server.so.0, which WebKitGTK links but
# X11-only systems may not have) falls back to the bundled copy in
# usr/lib/wayland-fallback/<soname>/.
#
# Sourced by AppRun (bash, set -e): must not fail.

_gsc_host_has_lib() {
  # ldconfig's cache knows the architecture; prefer it.
  local cache
  cache=$(ldconfig -p 2>/dev/null || /sbin/ldconfig -p 2>/dev/null || true)
  case "$cache" in
    *"$1 (libc6,x86-64)"*) return 0 ;;
  esac
  # Systems without an ldconfig cache: look in the usual 64-bit directories.
  local d
  for d in /usr/lib64 /lib64 /usr/lib/x86_64-linux-gnu /lib/x86_64-linux-gnu /usr/lib /lib; do
    if [ -e "$d/$1" ]; then
      return 0
    fi
  done
  return 1
}

for _gsc_dir in "${APPDIR:-$this_dir}"/usr/lib/wayland-fallback/*/; do
  [ -d "$_gsc_dir" ] || continue
  _gsc_lib=$(basename "$_gsc_dir")
  if ! _gsc_host_has_lib "$_gsc_lib"; then
    export LD_LIBRARY_PATH="${_gsc_dir%/}${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}"
  fi
done
unset -f _gsc_host_has_lib
unset _gsc_dir _gsc_lib
