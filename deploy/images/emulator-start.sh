#!/bin/sh
# Boots the headless emulator, waits for it, then runs the given command (default: keep running).
set -eu
if [ ! -e /dev/kvm ]; then
  echo "emulator-start: /dev/kvm is missing. Run the container with --device /dev/kvm." >&2
  exit 1
fi
emulator -avd kaas -no-window -no-audio -no-boot-anim -gpu swiftshader_indirect &
adb wait-for-device
until [ "$(adb shell getprop sys.boot_completed 2>/dev/null | tr -d '\r')" = "1" ]; do sleep 2; done
if [ "$#" -gt 0 ]; then exec "$@"; fi
wait
