#!/usr/bin/env bash
# Compila «Jarvis para Windows» (desktop-app/, Electron) EN EL SERVIDOR (por SSH) y lo PUBLICA en la descarga fija.
#
#   Ejecutar:   JC_HOST_SSH=usuario@servidor JC_PUBLIC_URL=https://chats.example.com deploy/build-windows.sh
#
# El instalador NSIS de electron-builder necesita wine para generar el desinstalador; para no instalar wine en
# ningún equipo se compila dentro del contenedor oficial electronuserland/builder:wine (Docker del servidor).
# Resultado: ~/jarvis-chats-build/desktop-app/dist/Jarvis-Setup.exe (servidor) y dist-apk/Jarvis-Setup.exe (local).
# Publicación (si PUBLICAR=1):
#   $JC_PUBLIC_URL/descargas/Jarvis-Setup.exe       (siempre el último)
#   $JC_PUBLIC_URL/descargas/version-windows.json
# (el enlace de la página de descarga lo pone la plantilla de deploy/build-apk.sh; nginx: una location por archivo
#  en deploy/nginx-jarvis-chats.conf)
#
# La app carga la web remota, así que solo hace falta recompilar si cambia desktop-app/ (ventana, avisos, icono…).
# Variables: VERSION (por defecto 1.0.<aammddHHMM>), PUBLICAR=0 (no publica), REMOTE (carpeta en el servidor).
set -euo pipefail

REPO="$(cd "$(dirname "$0")/.." && pwd)"
HOST="${JC_HOST_SSH:?Define JC_HOST_SSH=usuario@servidor (acceso SSH con clave)}"
PORT="${JC_SSH_PORT:-22}"
SSH=(ssh -p "$PORT" "$HOST")
RSYNC=(rsync -a --delete -e "ssh -p $PORT")
REMOTE="${REMOTE:-jarvis-chats-build}"
PUBLICAR="${PUBLICAR:-1}"
VERSION="${VERSION:-1.0.$(date +%y%m%d%H%M)}"
URL_BASE="${JC_PUBLIC_URL:-https://chats.example.com}/descargas"

echo "==> rsync de desktop-app al servidor (~/$REMOTE/desktop-app)"
"${SSH[@]}" "mkdir -p ~/$REMOTE/desktop-app"
"${RSYNC[@]}" --exclude node_modules/ --exclude dist/ "$REPO/desktop-app/" "$HOST:$REMOTE/desktop-app/"

echo "==> compilación en Docker (electronuserland/builder:wine), versión $VERSION"
"${SSH[@]}" VERSION="$VERSION" REMOTE="$REMOTE" bash -s <<'REMOTO'
set -euo pipefail
B=$HOME/$REMOTE/desktop-app
CACHE=$HOME/.cache/jarvis-desktop-build          # cachés de electron / electron-builder / npm entre compilaciones
mkdir -p "$CACHE/electron" "$CACHE/electron-builder" "$CACHE/npm"
rm -rf "$B/dist"
nice -n 10 docker run --rm \
  -v "$B":/project -w /project \
  -v "$CACHE/electron":/root/.cache/electron \
  -v "$CACHE/electron-builder":/root/.cache/electron-builder \
  -v "$CACHE/npm":/root/.npm \
  -e VERSION="$VERSION" \
  electronuserland/builder:wine \
  bash -c 'set -e
    npm ci --no-audit --no-fund
    npm version "$VERSION" --no-git-tag-version --allow-same-version >/dev/null
    npx electron-builder --win nsis --x64 --publish never
    chown -R '"$(id -u):$(id -g)"' /project/dist /project/node_modules /project/package.json'
ls -la "$B/dist/Jarvis-Setup.exe"
REMOTO

if [ "$PUBLICAR" = 1 ]; then
  echo "==> publicación en la descarga fija"
  "${SSH[@]}" VERSION="$VERSION" REMOTE="$REMOTE" URL_BASE="$URL_BASE" bash -s <<'PUBLICA'
set -euo pipefail
D=${DESCARGAS:-/var/www/jarvis-chats/descargas}
EXE=$HOME/$REMOTE/desktop-app/dist/Jarvis-Setup.exe
[ -f "$D/Jarvis-Setup.exe" ] && sudo cp -p "$D/Jarvis-Setup.exe" "$D/Jarvis-Setup-anterior.exe"
sudo cp "$EXE" "$D/.Jarvis-Setup.exe.nuevo" && sudo mv -f "$D/.Jarvis-Setup.exe.nuevo" "$D/Jarvis-Setup.exe"
TAM=$(stat -c %s "$EXE"); SHA=$(sha256sum "$EXE" | cut -c1-64); FECHA=$(date '+%d/%m/%Y %H:%M')
T=$(mktemp)
echo "{\"version\":\"$VERSION\",\"url\":\"$URL_BASE/Jarvis-Setup.exe\",\"size\":$TAM,\"sha256\":\"$SHA\",\"fecha\":\"$FECHA\"}" > "$T"
sudo cp "$T" "$D/version-windows.json" && rm -f "$T"
sudo chmod 644 "$D/Jarvis-Setup.exe" "$D/version-windows.json"
cat "$D/version-windows.json"; echo
PUBLICA
fi

echo "==> copia local"
mkdir -p "$REPO/dist-apk"
scp -P "$PORT" "$HOST:$REMOTE/desktop-app/dist/Jarvis-Setup.exe" "$REPO/dist-apk/Jarvis-Setup.exe"
ls -la "$REPO/dist-apk/Jarvis-Setup.exe"
[ "$PUBLICAR" = 1 ] && echo "Descarga: $URL_BASE/   ·   exe: $URL_BASE/Jarvis-Setup.exe"
exit 0
