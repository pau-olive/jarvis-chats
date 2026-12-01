#!/usr/bin/env bash
# Despliega el backend de Jarvis Chats en un servidor Linux por SSH (con clave, sin contraseña).
# Uso:  JC_HOST_SSH=usuario@servidor [JC_SSH_PORT=22] bash server/deploy.sh [--no-install] [--no-restart] [--build-web]
#  - exige el árbol de git limpio (lo desplegado tiene que estar en un commit)
#  - rsync de server/ y shared/ (y web/dist si existe) a ~/jarvis-chats/ del servidor (sin node_modules)
#  - npm install --omit=dev solo si cambió package.json
#  - instala/actualiza la unidad systemd jarvis-chats.service y reinicia
#    (KillMode=process: reiniciar NO mata los chats que viven en tmux)
set -euo pipefail
HOST="${JC_HOST_SSH:?Define JC_HOST_SSH=usuario@servidor}"
PORT="${JC_SSH_PORT:-22}"
REPO="$(cd "$(dirname "$0")/.." && pwd)"
SSH=(ssh -p "$PORT" "$HOST")
RSYNC=(rsync -az --delete -e "ssh -p $PORT")
INSTALL=1; RESTART=1; BUILD_WEB=0
for a in "$@"; do case "$a" in --no-install) INSTALL=0;; --no-restart) RESTART=0;; --build-web) BUILD_WEB=1;; esac; done

if [ -n "$(git -C "$REPO" status --porcelain --untracked-files=no 2>/dev/null)" ]; then
  echo "ERROR: hay cambios sin commit en $REPO. Haz commit antes de desplegar." >&2
  git -C "$REPO" status --short --untracked-files=no >&2; exit 1
fi
COMMIT="$(git -C "$REPO" rev-parse --short HEAD 2>/dev/null || echo sin-git)"

echo "== rsync"
"${SSH[@]}" 'mkdir -p ~/jarvis-chats'
"${RSYNC[@]}" --exclude node_modules --exclude '*.log' "$REPO/server/" "$HOST:jarvis-chats/server/"
"${RSYNC[@]}" "$REPO/shared/" "$HOST:jarvis-chats/shared/"
# --include=dev: tsc y vite son devDependencies y con NODE_ENV=production no se instalarían
if [ "$BUILD_WEB" = 1 ]; then (cd "$REPO/web" && npm install --include=dev --no-audit --no-fund --loglevel=error && npm run build); fi
if [ -f "$REPO/web/dist/index.html" ]; then
  "${SSH[@]}" 'mkdir -p ~/jarvis-chats/web'
  "${RSYNC[@]}" "$REPO/web/dist/" "$HOST:jarvis-chats/web/dist/"
  echo "web/dist subida"
else
  echo "AVISO: no hay web/dist (construir con: cd web && npm install && npm run build, o deploy.sh --build-web)"
fi

if [ "$INSTALL" = 1 ]; then
  echo "== dependencias"
  "${SSH[@]}" 'cd ~/jarvis-chats/server && h=$(sha1sum package.json | cut -c1-40) && \
    if [ ! -d node_modules ] || [ "$(cat node_modules/.pkg-sha 2>/dev/null)" != "$h" ]; then \
      nice -n 10 npm install --omit=dev --no-audit --no-fund --loglevel=error && echo "$h" > node_modules/.pkg-sha; \
    else echo "sin cambios"; fi'
fi

echo "== systemd"
"${SSH[@]}" 'sed -e "s|/home/jarvis|$HOME|g" -e "s|^User=jarvis$|User=$(id -un)|" -e "s|^Group=jarvis$|Group=$(id -gn)|" \
    ~/jarvis-chats/server/jarvis-chats.service > /tmp/jarvis-chats.service && \
  sudo install -m 644 /tmp/jarvis-chats.service /etc/systemd/system/jarvis-chats.service && \
  sudo systemctl daemon-reload && sudo systemctl enable jarvis-chats.service >/dev/null 2>&1 || true'
if [ "$RESTART" = 1 ]; then
  "${SSH[@]}" 'sudo systemctl restart jarvis-chats.service && sleep 2 && systemctl is-active jarvis-chats.service && \
    . ~/.config/jarvis-chats/env 2>/dev/null; curl -s -m 5 "http://${JC_HOST:-127.0.0.1}:${JC_PORT:-3330}/api/health"; echo'
fi
echo "== listo ($COMMIT)"
