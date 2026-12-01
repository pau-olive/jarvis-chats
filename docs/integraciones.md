# Integraciones opcionales

La app funciona sin nada de esto: son piezas que Pau usa en su instalación y que se dejan genéricas y desactivadas
por defecto.

## Control de PCs desde la IA (`equipos.json`)

La app de Windows añade `JarvisEquipo/<hostname>` a su User-Agent. El backend antepone a cada mensaje que recibe la
IA una etiqueta `[Le hablo desde: …]` (que el usuario no ve) para que «ábreme esto» se haga en el dispositivo desde
el que se escribe. Si además se define qué comando controla cada PC, la IA lo sabe usar:

```json
// ~/.config/jarvis-chats/equipos.json  (o la ruta de JC_EQUIPOS_FILE)
{
  "MI-SOBREMESA": { "nombre": "PC de sobremesa", "mando": "~/bin/pc-ctl.sh" },
  "MI-PORTATIL":  { "nombre": "Portátil",        "mando": "~/bin/portatil-ctl.sh" }
}
```

Cada `mando` es un script propio (no incluido: depende de cómo llegues a tus PCs, por SSH, túnel inverso, etc.)
que debe entender al menos `status` (imprime `ready`/`online` u `offline`). Ajustes → Dispositivos enseña su estado.

## El móvil como herramienta (`deploy/movil/movil` y la app Jarvis Control)

- La APK tiene dos sabores: `principal` («Jarvis»: chats y avisos, sin permisos delicados) y `control`
  («Jarvis Control»: servicio de accesibilidad, notificaciones, SMS…). Están separadas para que Play Protect no
  bloquee la de chats si desconfía de la de control.
- Jarvis Control abre un WebSocket con el backend (`/api/movil/ws`) y obedece comandos.
- `deploy/movil/movil` es una CLI en Python para que las IAs usen el móvil desde la terminal del servidor:
  `movil pantalla`, `movil tocar "Enviar"`, `movil notis`, `movil aviso "texto"`… (`movil ayuda` para todo).
  Lee el token de `JC_TOKEN` o `~/.config/jarvis-chats/token` y el puerto de `~/.config/jarvis-chats/env`.
- `deploy/movil/movil-falso.mjs` simula un móvil para probar el canal sin teléfono.

## Sincronización de conversaciones entre PCs (`deploy/conv-sync`)

Claude Code guarda cada conversación en un `.jsonl`. `conv-sync.py` las sincroniza entre la WSL de varios PCs y el
servidor **solo por añadido** (nunca sobrescribe), para que la lista de la app enseñe también las conversaciones
empezadas en otros equipos y se puedan retomar desde el móvil. Detecta ramas divergentes, conserva la perdedora y
no toca sesiones abiertas. Variables: `CONV_SYNC_HUB`, `CONV_SYNC_SSH`, `CONV_SYNC_PORT`, `CONV_SYNC_NOMBRES`.
Pruebas: `python3 deploy/conv-sync/test_auto.py` (y `test_robustez.py`, `test_antiguas.py`).

## Túnel de respaldo (`server/tunel-url.sh`)

Algunas redes (wifis de centros de estudio, por ejemplo) bloquean los dominios de DNS dinámico. El script levanta un
túnel rápido de Cloudflare y publica su URL en `/api/alternativas`; la web, la APK y la app de Windows la guardan y
saltan a ella si el dominio principal no responde.

## Salida a internet por proxy (`server/src/salida.ts`)

Proxy HTTP CONNECT local por el que salen los procesos de Claude. Si la API devuelve un bloqueo temporal (403 de
Cloudflare), el tráfico hacia Anthropic pasa un rato por una lista de proxies configurables y el turno se reintenta
solo. Sin `~/.jarvis-chats/salida.json` todo sale directo.

## Modelos locales con OpenCode

`server/src/adapters/opencode.ts` lanza `opencode acp` con proveedores compatibles con OpenAI (`IA_PC_URL`,
`IA_ASUS_URL`, …). Pau los tiene detrás de un proxy que enciende el PC por Wake-on-LAN al primer uso, por eso la app
enseña «Despertando el modelo…» mientras tanto. Los modelos se leen de `~/.config/opencode/opencode.json`.
