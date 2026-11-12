#!/bin/sh
set -eu
if [ -z "${LINGQITU_LK666_URL:-}" ] && [ -n "${LK666_BASE_URL:-}" ]; then
  LINGQITU_LK666_URL=$LK666_BASE_URL
  export LINGQITU_LK666_URL
fi
if [ -z "${LINGQITU_LK666_KEY:-}" ] && [ -n "${LK666_API_KEY:-}" ]; then
  LINGQITU_LK666_KEY=$LK666_API_KEY
  export LINGQITU_LK666_KEY
fi
export LINGQITU_US_PORT="${LINGQITU_US_PORT:-8788}"
exec /opt/lingqitu-node/current/bin/node /opt/lingqitu-us-next/fdee5d2/commercial/us/server.mjs
