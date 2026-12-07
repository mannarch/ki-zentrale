#!/usr/bin/env bash
# Startet die KI-Zentrale neu (im Hintergrund).
cd "$(dirname "$0")"
for p in $(pgrep -f "^node server.js"); do kill "$p"; done
sleep 0.5
nohup ./start.sh > zentrale.log 2>&1 &
sleep 1.5
cat zentrale.log
