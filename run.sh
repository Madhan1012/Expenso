#!/usr/bin/env bash
# Runs both servers in the foreground. Ctrl+C stops both — no orphaned processes.
# Backend on 127.0.0.1:6004 also serves the production frontend build (frontend/dist)
# for Tailscale Serve (https://<host>.ts.net:6005 -> http://127.0.0.1:6004), while
# Vite on 127.0.0.1:6005 keeps local dev live-reload working without binding tailscale0.
set -euo pipefail

cd "$(dirname "$0")"

EXP_PYTHON="${EXP_PYTHON:-/home/madhan/miniconda3/envs/exp/bin/python}"

if [ ! -x "$EXP_PYTHON" ]; then
  echo "Conda env 'exp' Python not found: $EXP_PYTHON" >&2
  exit 1
fi
if [ ! -x frontend/node_modules/.bin/vite ]; then
  echo "Frontend deps missing. Run: cd frontend && npm install" >&2
  exit 1
fi

# Keep the production bundle fresh for the single-origin Tailscale/backend server.
if [ ! -f frontend/dist/index.html ] || [ ! -f frontend/dist/sw.js ] || [ -n "$(find frontend/src frontend/index.html frontend/public frontend/vite.config.ts -newer frontend/dist/index.html -print -quit 2>/dev/null)" ]; then
  echo "Building frontend production bundle..."
  (cd frontend && ./node_modules/.bin/vite build)
fi

port_in_use() {
  "$EXP_PYTHON" - "$1" <<'PY'
import socket, sys
s = socket.socket()
# SO_REUSEADDR lets the check ignore TIME_WAIT sockets left by a just-stopped server,
# while still detecting a live process that is actually listening.
s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
try:
    s.bind(("127.0.0.1", int(sys.argv[1])))
except OSError:
    sys.exit(0)   # in use
finally:
    s.close()
sys.exit(1)       # free
PY
}

for port in 6004 6005; do
  if port_in_use "$port"; then
    echo "Port $port is already in use. Stop the other server first." >&2
    exit 1
  fi
done

echo "Starting backend  -> http://127.0.0.1:6004 (API + built SPA, docs: /docs)"
(cd backend && "$EXP_PYTHON" -m uvicorn app.main:app --host 127.0.0.1 --port 6004 --proxy-headers) &
BACKEND_PID=$!

echo "Starting frontend -> http://127.0.0.1:6005"
(cd frontend && ./node_modules/.bin/vite --host 127.0.0.1 --port 6005 --strictPort) &
FRONTEND_PID=$!

cleanup() {
  trap - INT TERM EXIT
  echo "Stopping both servers..."
  kill "$BACKEND_PID" "$FRONTEND_PID" 2>/dev/null || true
  wait "$BACKEND_PID" 2>/dev/null || true
  wait "$FRONTEND_PID" 2>/dev/null || true
}
trap cleanup INT TERM EXIT

echo "Both servers started. Press Ctrl+C to stop them."
wait
