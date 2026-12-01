#!/usr/bin/env bash
# Compila la APK Android de Jarvis Chats EN EL SERVIDOR (por SSH), la firma y la PUBLICA en la descarga fija.
#
#   Ejecutar desde la WSL:   JC_HOST_SSH=usuario@servidor JC_PUBLIC_URL=https://chats.example.com deploy/build-apk.sh
#
# Pasos: rsync de web/dist + android-app/ a ~/jarvis-chats-build/ del servidor,
#        npm ci (solo si cambia package-lock), web -> android-app/www, npx cap sync android,
#        ./gradlew assembleRelease (R8 + shrink, solo arm64), firma con apksigner (keystore de siempre),
#        ~/jarvis-chats-build/Jarvis.apk (servidor) y dist-apk/Jarvis.apk (local),
#        y publicación (si PUBLICAR=1): descargas/Jarvis.apk + version.json + index.html (servidos por nginx), que sirven
#          $JC_PUBLIC_URL/descargas/            (página de descarga)
#          $JC_PUBLIC_URL/descargas/Jarvis.apk  (siempre la última)
#          $JC_PUBLIC_URL/descargas/version.json (la lee la app para avisar)
#        Antes de publicar comprueba que la APK nueva se instala ENCIMA de la publicada:
#        mismo certificado de firma y versionCode mayor. Si no, no publica.
#
# Web empaquetada: web/dist local si existe; si no, WEB_REMOTA (ruta en el servidor, p. ej. ~/jarvis-chats/web/dist,
# la que está en producción); si no hay ninguna, android-app/www-placeholder/ (APK de prueba).
# Variables opcionales:
#   VERSION_CODE, VERSION_NAME   por defecto: fecha/hora (siempre creciente)
#   PUBLICAR=0                   compila y firma pero NO toca la descarga pública
#   REMOTE=<carpeta>             carpeta de trabajo en el servidor (por defecto jarvis-chats-build)
#   WEB_REMOTA=<ruta>            web ya compilada en el servidor
#   GRADLE_XMX=1g                memoria de Gradle (por defecto 1536m; el servidor va justo de RAM)
#   DESCARGAS=<carpeta>          (pruebas) carpeta de publicación (por defecto /var/www/jarvis-chats/descargas)
set -euo pipefail

REPO="$(cd "$(dirname "$0")/.." && pwd)"
HOST="${JC_HOST_SSH:?Define JC_HOST_SSH=usuario@servidor (acceso SSH con clave)}"
PORT="${JC_SSH_PORT:-22}"
SSH=(ssh -p "$PORT" "$HOST")
RSYNC=(rsync -a --delete -e "ssh -p $PORT")
REMOTE="${REMOTE:-jarvis-chats-build}"
PUBLICAR="${PUBLICAR:-1}"
WEB_REMOTA="${WEB_REMOTA:-}"
GRADLE_XMX="${GRADLE_XMX:-1536m}"
URL_BASE="${JC_PUBLIC_URL:-https://chats.example.com}/descargas"

VERSION_CODE="${VERSION_CODE:-$(date +%y%j%H%M)}"   # aa+día del año+hhmm, p.ej. 263131327 (creciente, cabe en int)
VERSION_NAME="${VERSION_NAME:-1.0.$(date +%Y%m%d.%H%M)}"

echo "==> rsync al servidor (~/$REMOTE)"
"${SSH[@]}" "mkdir -p ~/$REMOTE/web"
if [ -f "$REPO/web/dist/index.html" ]; then
  "${RSYNC[@]}" "$REPO/web/dist/" "$HOST:$REMOTE/web/dist/"
  echo "    web/dist incluida"
elif [ -n "$WEB_REMOTA" ]; then
  "${SSH[@]}" "test -f $WEB_REMOTA/index.html && rm -rf ~/$REMOTE/web/dist && cp -r $WEB_REMOTA ~/$REMOTE/web/dist"
  echo "    web del servidor incluida ($WEB_REMOTA)"
else
  "${SSH[@]}" "rm -rf ~/$REMOTE/web/dist"
  echo "    AVISO: no hay web/dist; se empaqueta la página de prueba (www-placeholder)"
fi
"${RSYNC[@]}" \
  --exclude node_modules/ --exclude www/ \
  --exclude android/.gradle/ --exclude android/build/ --exclude android/app/build/ \
  --exclude android/local.properties --exclude android/capacitor-cordova-android-plugins/ \
  --exclude android/app/src/main/assets/public/ \
  --exclude android/app/src/main/assets/capacitor.config.json \
  --exclude android/app/src/main/assets/capacitor.plugins.json \
  --filter='P package-lock.json' \
  "$REPO/android-app/" "$HOST:$REMOTE/android-app/"

echo "==> compilación remota"
"${SSH[@]}" VERSION_CODE="$VERSION_CODE" VERSION_NAME="$VERSION_NAME" REMOTE="$REMOTE" GRADLE_XMX="$GRADLE_XMX" JC_SERVIDOR="${JC_PUBLIC_URL:-https://chats.example.com}" bash -s <<'REMOTO'
set -euo pipefail
export PATH=/usr/bin:/bin:/usr/local/bin:$PATH          # Node 22 de /usr/bin
export JAVA_HOME=${JAVA_HOME:-/usr/lib/jvm/java-21-openjdk-amd64}                 # Capacitor 8 / AGP 8.13 piden JDK 21
export PATH=$JAVA_HOME/bin:$PATH
export ANDROID_HOME=$HOME/android-sdk ANDROID_SDK_ROOT=$HOME/android-sdk
export GRADLE_USER_HOME=${GRADLE_USER_HOME:-$HOME/.gradle}
BT=$ANDROID_HOME/build-tools/36.0.0
B=$HOME/$REMOTE
FIRMA=$HOME/.config/jarvis-chats/firma
COPIA=${JC_FIRMA_COPIA:-$HOME/.local/share/jarvis-chats-firma}   # copia de seguridad del keystore
cd "$B/android-app"

# Dependencias JS: solo si cambia el lock
SUM=$( (cat package.json package-lock.json 2>/dev/null || true) | sha256sum | cut -c1-16)
if [ ! -d node_modules ] || [ "$(cat node_modules/.jc-stamp 2>/dev/null)" != "$SUM" ]; then
  if [ -f package-lock.json ]; then npm ci --no-audit --no-fund; else npm install --no-audit --no-fund; fi
  echo "$SUM" > node_modules/.jc-stamp
fi

# Web a empaquetar
rm -rf www
if [ -f "$B/web/dist/index.html" ]; then cp -r "$B/web/dist" www; else cp -r www-placeholder www; fi

npx cap sync android

# Keystore (se crea una vez, con copia en el WD; nunca entra en el repo)
mkdir -p "$FIRMA"; chmod 700 "$FIRMA"
if [ ! -f "$FIRMA/jarvis-chats.keystore" ] && [ -f "$COPIA/jarvis-chats.keystore" ]; then
  # NUNCA crear otra firma si existe la de siempre: con otra firma la APK no se instala encima.
  echo "==> restaurando el keystore desde la copia ($COPIA)"
  sudo cp -p "$COPIA/jarvis-chats.keystore" "$COPIA/clave.txt" "$FIRMA/" && sudo chown "$(id -un):$(id -gn)" "$FIRMA"/*
fi
if [ ! -f "$FIRMA/jarvis-chats.keystore" ]; then
  echo "==> creando keystore nuevo (primera vez)"
  umask 077
  head -c 32 /dev/urandom | base64 | tr -dc 'A-Za-z0-9' | head -c 32 > "$FIRMA/clave.txt"
  keytool -genkeypair -noprompt -keystore "$FIRMA/jarvis-chats.keystore" -storetype PKCS12 \
    -alias jarvis-chats -keyalg RSA -keysize 4096 -validity 36500 \
    -dname "CN=Jarvis Chats, C=ES" \
    -storepass "$(cat "$FIRMA/clave.txt")" -keypass "$(cat "$FIRMA/clave.txt")"
  chmod 600 "$FIRMA/clave.txt" "$FIRMA/jarvis-chats.keystore"
  sudo mkdir -p "$COPIA" && sudo chown "$(id -un):$(id -gn)" "$COPIA" && chmod 700 "$COPIA"
  cp -p "$FIRMA/jarvis-chats.keystore" "$FIRMA/clave.txt" "$COPIA/"
fi

cd android
echo "sdk.dir=$ANDROID_HOME" > local.properties
nice -n 10 ./gradlew --no-daemon -q assemblePrincipalRelease assembleControlRelease -Dorg.gradle.jvmargs="-Xmx$GRADLE_XMX -Dfile.encoding=UTF-8" \
  -PjcVersionCode="$VERSION_CODE" -PjcVersionName="$VERSION_NAME" -PjcServidor="$JC_SERVIDOR"

# dos apps: Jarvis (chats/avisos, sin permisos delicados) y Jarvis Control (que las IAs usen el móvil)
for SABOR in principal control; do
  NOM=$([ $SABOR = principal ] && echo Jarvis || echo JarvisControl)
  IN=app/build/outputs/apk/$SABOR/release/app-$SABOR-release-unsigned.apk
  "$BT/zipalign" -f -p 4 "$IN" "$B/$NOM-aligned.apk"
  "$BT/apksigner" sign --ks "$FIRMA/jarvis-chats.keystore" --ks-key-alias jarvis-chats \
    --ks-pass file:"$FIRMA/clave.txt" \
    --out "$B/$NOM.apk" "$B/$NOM-aligned.apk"
  rm -f "$B/$NOM-aligned.apk" "$B/$NOM.apk.idsig"
  echo "==> verificación $NOM"
  "$BT/apksigner" verify "$B/$NOM.apk"
  "$BT/aapt" dump badging "$B/$NOM.apk" | grep -E "^package:|^application-label:" || true
  echo "permisos: $("$BT/aapt" dump badging "$B/$NOM.apk" | grep -c '^uses-permission')"
  ls -la "$B/$NOM.apk"
done
REMOTO

if [ "$PUBLICAR" = 1 ]; then
  echo "==> publicación en la descarga fija"
  "${SSH[@]}" VERSION_CODE="$VERSION_CODE" VERSION_NAME="$VERSION_NAME" REMOTE="$REMOTE" URL_BASE="$URL_BASE" DESCARGAS="${DESCARGAS:-}" bash -s <<'PUBLICA'
set -euo pipefail
BT=$HOME/android-sdk/build-tools/36.0.0
D=${DESCARGAS:-/var/www/jarvis-chats/descargas}
NUEVA=$HOME/$REMOTE/Jarvis.apk
cert() { "$BT/apksigner" verify --print-certs "$1" | awk '/certificate SHA-256 digest/ && !x {print $NF; x=1}'; }
vcode() { "$BT/aapt" dump badging "$1" | sed -n "s/^package:.* versionCode='\([0-9]*\)'.*/\1/p"; }
if [ -f "$D/Jarvis.apk" ]; then
  C_VIEJA=$(cert "$D/Jarvis.apk"); C_NUEVA=$(cert "$NUEVA")
  V_VIEJA=$(vcode "$D/Jarvis.apk"); V_NUEVA=$(vcode "$NUEVA")
  echo "    publicada: $V_VIEJA  $C_VIEJA"
  echo "    nueva:     $V_NUEVA  $C_NUEVA"
  [ -n "$C_NUEVA" ] && [ "$C_VIEJA" = "$C_NUEVA" ] || { echo "ERROR: la firma no coincide con la APK publicada; NO se publica (no se instalaría encima)"; exit 1; }
  [ "$V_NUEVA" -gt "$V_VIEJA" ] || { echo "ERROR: versionCode $V_NUEVA no es mayor que $V_VIEJA; NO se publica"; exit 1; }
  sudo cp -p "$D/Jarvis.apk" "$D/Jarvis-anterior.apk"
fi
# Jarvis Control (app aparte): su propio version.json; se comprueba la firma si ya había una publicada
CTRL=$HOME/$REMOTE/JarvisControl.apk
if [ -f "$D/JarvisControl.apk" ]; then
  [ "$(cert "$D/JarvisControl.apk")" = "$(cert "$CTRL")" ] || { echo "ERROR: la firma de Jarvis Control no coincide; NO se publica"; exit 1; }
fi
sudo cp "$CTRL" "$D/.JarvisControl.apk.nueva" && sudo mv -f "$D/.JarvisControl.apk.nueva" "$D/JarvisControl.apk"
TAMC=$(stat -c %s "$CTRL"); SHAC=$(sha256sum "$CTRL" | cut -c1-64)
TAM=$(stat -c %s "$NUEVA"); SHA=$(sha256sum "$NUEVA" | cut -c1-64)
FECHA=$(date '+%d/%m/%Y %H:%M')
T=$(mktemp -d)
# primero el .apk (vía temporal + mv, para que nadie baje uno a medias) y después version.json
sudo cp "$NUEVA" "$D/.Jarvis.apk.nueva" && sudo mv -f "$D/.Jarvis.apk.nueva" "$D/Jarvis.apk"
cat > "$T/version.json" <<JSON
{"versionCode":$VERSION_CODE,"versionName":"$VERSION_NAME","url":"$URL_BASE/Jarvis.apk?v=$VERSION_CODE","size":$TAM,"sha256":"$SHA","fecha":"$FECHA"}
JSON
cat > "$T/version-control.json" <<JSON
{"versionCode":$VERSION_CODE,"versionName":"$VERSION_NAME","url":"$URL_BASE/JarvisControl.apk?v=$VERSION_CODE","size":$TAMC,"sha256":"$SHAC","fecha":"$FECHA"}
JSON
MB=$(awk "BEGIN{printf \"%.1f\", $TAM/1048576}")
cat > "$T/index.html" <<HTML
<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="theme-color" content="#1d1c1a"><meta name="robots" content="noindex"><title>Jarvis · descargar</title>
<style>:root{color-scheme:light dark;--bg:#f6f4ef;--card:#fff;--tx:#2a2721;--mu:#8a857a;--ln:#e5e0d5;--ac:#c4673f}
@media(prefers-color-scheme:dark){:root{--bg:#1d1c1a;--card:#282724;--tx:#ece9e2;--mu:#8f8a80;--ln:#34322e;--ac:#d97a52}}
body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:var(--bg);color:var(--tx);font:16px/1.5 system-ui,-apple-system,sans-serif;padding:16px;box-sizing:border-box}
.c{background:var(--card);border:1px solid var(--ln);border-radius:20px;padding:28px 24px;max-width:360px;width:100%;text-align:center}
h1{font-size:22px;margin:0 0 4px;font-weight:650}p{margin:0;color:var(--mu);font-size:14px}
a.b{display:block;margin:22px 0 14px;padding:13px;border-radius:14px;background:var(--ac);color:#fff;text-decoration:none;font-weight:650}
small{color:var(--mu);font-size:12.5px;line-height:1.6;display:block}</style></head>
<body><div class="c"><h1>Jarvis</h1><p>Versión $VERSION_NAME · $FECHA</p>
<a class="b" href="$URL_BASE/Jarvis.apk?v=$VERSION_CODE">Descargar e instalar ($MB MB)</a>
<small>Se instala encima de la que tengas: no pierdes la sesión ni los chats.<br>Los cambios de pantalla llegan solos a la app sin reinstalar.</small>
<p style="margin-top:22px"><b>Jarvis Control</b> (opcional): para que tus IAs usen el móvil.</p>
<a class="b" style="background:transparent;color:var(--ac);border:1px solid var(--ac)" href="$URL_BASE/JarvisControl.apk?v=$VERSION_CODE">Descargar Jarvis Control</a>
<small>Google puede avisar porque pide accesibilidad y SMS: «Más detalles» → «Instalar de todas formas».</small>
<p style="margin-top:22px"><b>Jarvis para Windows</b>: la misma app en una ventana propia, con avisos de Windows.</p>
<a class="b" style="background:transparent;color:var(--ac);border:1px solid var(--ac)" href="$URL_BASE/Jarvis-Setup.exe">Descargar para Windows</a>
<small>No está firmado: Windows SmartScreen avisará. Pulsa «Más información» → «Ejecutar de todas formas». Se instala solo en tu usuario, sin pedir administrador, y se desinstala desde Configuración → Aplicaciones.</small></div></body></html>
HTML
sudo cp "$T/version.json" "$T/version-control.json" "$T/index.html" "$D/" && sudo chmod 644 "$D/version.json" "$D/version-control.json" "$D/index.html" "$D/Jarvis.apk" "$D/JarvisControl.apk"
rm -rf "$T"
cat "$D/version.json"
PUBLICA
else
  echo "==> PUBLICAR=0: no se toca la descarga pública"
fi

echo "==> copia local"
mkdir -p "$REPO/dist-apk"
scp -P "$PORT" "$HOST:$REMOTE/Jarvis.apk" "$REPO/dist-apk/Jarvis.apk"
scp -P "$PORT" "$HOST:$REMOTE/JarvisControl.apk" "$REPO/dist-apk/JarvisControl.apk"
scp -P "$PORT" "$HOST:$REMOTE/android-app/package-lock.json" "$REPO/android-app/package-lock.json"
ls -la "$REPO/dist-apk/Jarvis.apk"
echo "OK: $REPO/dist-apk/Jarvis.apk  (servidor: ~/$REMOTE/Jarvis.apk)  versión $VERSION_NAME ($VERSION_CODE)"
if [ "$PUBLICAR" = 1 ]; then echo "Descarga: $URL_BASE/   ·   APK: $URL_BASE/Jarvis.apk"; fi
