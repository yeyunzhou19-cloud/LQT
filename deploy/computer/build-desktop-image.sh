#!/bin/sh
# Writes the desktop image package list on this machine.
# It does not call Aliyun, does not create an instance, and does not register an image.
set -eu
if [ "${1:-}" = "--create" ]; then
  echo "this script does not create an Aliyun instance or image" >&2
  exit 2
fi
out=${1:-deploy/computer/desktop-image-packages.txt}
mkdir -p "$(dirname "$out")"
cat > "$out" << 'EOF'
xorg
xfce4
xfce4-session
dbus-x11
scrot
xdotool
ffmpeg
novnc
websockify
firefox
aliyun-assist
EOF
echo "wrote $out"
echo "no Aliyun instance or image was created"
