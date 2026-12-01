#!/usr/bin/env bash
# Túnel de Cloudflare de respaldo (opcional) para redes que bloquean el dominio principal
# (p. ej. cortafuegos que vetan la categoría «Dynamic DNS»; *.trycloudflare.com suele pasar).
# - Si el contenedor jc-tunel no existe o está parado, lo crea/arranca.
# - Apunta su URL (aleatoria: cambia al recrearse) en ~/.jarvis-chats/alternativas.json, que sirve /api/alternativas.
# La app (web, Android y Windows) la guarda cada vez que conecta y salta a ella si la principal no responde.
# Uso (cron cada minuto):  * * * * * JC_DOMINIO=chats.example.com ~/jarvis-chats/server/tunel-url.sh
set -u
DOMINIO="${JC_DOMINIO:?Define JC_DOMINIO con el dominio público de la app (p. ej. chats.example.com)}"
C=jc-tunel
F="$HOME/.jarvis-chats/alternativas.json"
if ! docker inspect -f '{{.State.Running}}' "$C" 2>/dev/null | grep -q true; then
  docker start "$C" >/dev/null 2>&1 || docker run -d --name "$C" --restart unless-stopped --network host \
    cloudflare/cloudflared:latest tunnel --no-autoupdate --url https://127.0.0.1:443 --no-tls-verify \
    --http-host-header "$DOMINIO" --origin-server-name "$DOMINIO" >/dev/null
  sleep 15
fi
u=$(docker logs "$C" 2>&1 | grep -o 'https://[a-z0-9-]*\.trycloudflare\.com' | tail -1)
[ -n "$u" ] || exit 0
nuevo="{\"bases\":[\"$u\"]}"
[ "$(cat "$F" 2>/dev/null)" = "$nuevo" ] || { printf '%s' "$nuevo" > "$F.tmp" && mv "$F.tmp" "$F"; }
