#!/usr/bin/env bash
# Startet die KI-Zentrale auf diesem Rechner und im Tailscale-Netz.
cd "$(dirname "$0")"
TSIP=$(tailscale ip -4 2>/dev/null | head -1)
export HOST="127.0.0.1${TSIP:+,$TSIP}"
export PORT="${PORT:-4321}"
[ -z "$EXTRA_DIRS" ] && [ -d ../ki-agentur ] && export EXTRA_DIRS="$(cd ../ki-agentur && pwd)"
exec node server.js
