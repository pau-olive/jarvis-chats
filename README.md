<p align="center"><img src="docs/cover.png" alt="Jarvis Chats" width="100%"></p>

# Jarvis Chats

App de chats propia, con el aspecto de la app de Claude, para hablar desde el móvil, el PC o el navegador con
agentes de IA (Claude Code, Codex, modelos locales con OpenCode y un asistente OpenClaw) que se ejecutan como
procesos persistentes en un servidor de casa.

![Licencia MIT](https://img.shields.io/badge/licencia-MIT-blue)
![TypeScript](https://img.shields.io/badge/TypeScript-5-3178c6)
![Node.js](https://img.shields.io/badge/Node.js-22.18%2B-339933)
![Estado](https://img.shields.io/badge/estado-en%20uso%20diario-brightgreen)

## Qué hace

- **Un chat = un proceso que no muere.** Cada conversación corre en su propia sesión `tmux` en el servidor: sigue
  trabajando aunque cierres la app, sobrevive a reinicios del backend y se retoma desde cualquier dispositivo.
- **Varios agentes en una misma interfaz.** Claude Code (con varias cuentas y rotación automática cuando una se
  queda sin cupo), Codex, modelos locales vía OpenCode y un asistente OpenClaw por ACP, con selector de modelo.
- **Preguntas y permisos como en la app de Claude.** `AskUserQuestion` sale como botones (también multiselección) y
  las aprobaciones de herramientas como tarjetas Permitir / Permitir siempre / Denegar con su diff.
- **Todo el historial, buscable.** La lista mezcla los chats de la app con las conversaciones nativas de Claude Code
  del servidor (también las sincronizadas desde otros PCs) y un buscador de texto completo (SQLite FTS5) encuentra
  y resalta cualquier frase dentro de ellas.
- **Tres clientes, una web.** APK Android (Capacitor) que se actualiza en caliente sin reinstalar, app de Windows
  (Electron) con avisos nativos, y navegador. Streaming en directo por WebSocket, subagentes y shells en segundo
  plano visibles, adjuntos, voz (Whisper local), grupos Personal / Trabajo, chats ocultos con contraseña y monitor de
  RAM del servidor.
- **Modo demo** con datos inventados para ver la interfaz completa sin servidor ni cuentas.

## Capturas

Capturas reales de la interfaz en modo demo (`?mock=1`).

| Escritorio | |
|---|---|
| ![Chat con herramientas y subagentes](docs/screenshots/escritorio-chat.png) | ![Tarjeta de permiso con diff (oscuro)](docs/screenshots/escritorio-permiso-oscuro.png) |
| ![Pregunta de Claude con botones](docs/screenshots/escritorio-pregunta.png) | ![Selector de agente, cuenta y modelo](docs/screenshots/escritorio-selector-agente.png) |

| Móvil | | | |
|---|---|---|---|
| <img src="docs/screenshots/movil-lista.png" width="200" alt="Lista de chats"> | <img src="docs/screenshots/movil-pregunta-oscuro.png" width="200" alt="Pregunta multiselección"> | <img src="docs/screenshots/movil-streaming.png" width="200" alt="Respuesta en streaming"> | <img src="docs/screenshots/movil-ia-local-oscuro.png" width="200" alt="Despertando el modelo local"> |

## Arquitectura

```mermaid
flowchart LR
  subgraph Clientes
    A[APK Android<br/>Capacitor + web empaquetada]
    W[App Windows<br/>Electron]
    B[Navegador]
  end
  A & W & B -- HTTPS / WSS --> N[nginx]
  N --> S[Backend Node<br/>server/src/main.ts]
  S -- "una sesión tmux por chat" --> R[runner.mjs]
  R -- stdio JSON --> C1[claude -p stream-json]
  R -- JSON-RPC --> C2[codex app-server]
  R -- ACP --> C3[opencode acp / OpenClaw]
  S -. lee .-> H[(~/.claude*/projects/*.jsonl<br/>historial nativo)]
  S --> D[(~/.jarvis-chats<br/>estado + índice FTS5)]
```

- **`server/`**: backend HTTP + WebSocket en Node 22 ejecutando TypeScript directamente (`--experimental-strip-types`,
  sin paso de compilación). Gestiona chats, sesiones de login, historial, búsqueda, avisos y adaptadores.
- **`runner.mjs`**: el puente que vive dentro de cada `tmux`. Lanza el CLI del agente, escribe cada línea de salida
  con marca de tiempo en `out.jsonl` y escucha en un socket unix lo que debe escribir en su stdin. Si el backend se
  reinicia, relee `out.jsonl` desde el último offset y se reengancha.
- **Adaptadores** (`server/src/adapters/`): traducen el protocolo de cada CLI (stream-json de Claude Code,
  JSON-RPC de Codex, ACP de OpenCode/OpenClaw) a un modelo común de mensajes y partes (`shared/types.ts`).
- **`web/`**: React 18 + Zustand + Vite. Lista virtualizada, Markdown con resaltado, visor de PDF/DOCX/hojas/ZIP,
  y un backend simulado (`web/src/mock/`) para el modo demo.
- **`android-app/`** y **`desktop-app/`**: envoltorios nativos de la misma web.
- **`deploy/`**: scripts de compilación de APK y Windows, configuración de nginx e integraciones opcionales
  (ver [docs/integraciones.md](docs/integraciones.md)).

## Tecnologías

- TypeScript, Node.js 22 (`node:sqlite` con FTS5, `ws`), tmux
- React 18, Zustand, Vite, react-markdown, highlight.js, pdf.js, TanStack Virtual
- Capacitor 8 (Android, plugins nativos en Java), Electron
- Claude Code CLI, Codex CLI, OpenCode, Agent Client Protocol (ACP)
- Python (sincronización de conversaciones, CLI del móvil, transcripción con Whisper)
- Playwright para las capturas y pruebas de interfaz

## Puesta en marcha

### Requisitos

- Node.js 22.18 o superior y npm.
- Para el backend real: Linux, `tmux` y al menos un agente instalado y con sesión iniciada (por ejemplo, el CLI
  oficial `claude` en `~/.local/bin/claude`). Codex, OpenCode y OpenClaw son opcionales.

> Si tu shell tiene `NODE_ENV=production`, npm no instala las dependencias de desarrollo (TypeScript, Vite).
> Usa `npm install --include=dev` como en los comandos de abajo.

### Modo demo (sin servidor ni cuentas)

```bash
git clone https://github.com/pau-olive/jarvis-chats.git
cd jarvis-chats/web
npm install --include=dev
npm run dev
# abre http://localhost:5173/?mock=1
```

O compilado: `npm run build && npx vite preview`, y abre `http://localhost:4173/?mock=1`.
En modo demo el login acepta cualquier contraseña y las respuestas se simulan en streaming.

### Backend real

```bash
# 1. backend
cd server
npm install --include=dev
npm run typecheck        # comprobación de tipos
npm test                 # pruebas sintéticas de los adaptadores (no necesitan los CLI)

# 2. web (la sirve el propio backend desde web/dist)
cd ../web
npm install --include=dev
npm run build

# 3. configuración y arranque
cd ..
cp .env.example .env     # pon al menos JC_PASSWORD
set -a; . ./.env; set +a
cd server && npm start   # http://127.0.0.1:3330
```

En producción la configuración va en `~/.config/jarvis-chats/env` y el backend corre como servicio systemd
(`server/jarvis-chats.service`, con `KillMode=process` para que reiniciar no mate los chats). `server/deploy.sh`
lo despliega por SSH: `JC_HOST_SSH=usuario@servidor bash server/deploy.sh --build-web`. Delante va nginx con HTTPS
y WebSockets: hay un ejemplo en `deploy/nginx-jarvis-chats.conf`.

### Apps Android y Windows

- **Android**: `JC_HOST_SSH=usuario@servidor JC_PUBLIC_URL=https://chats.tudominio.com deploy/build-apk.sh`
  compila en el servidor (JDK 21 y Android SDK), firma con un keystore propio que nunca entra en el repo y publica
  `Jarvis.apk` + `version.json` en `/descargas/`. La URL del backend se fija al compilar (`-PjcServidor`); la web
  empaquetada debe compilarse con `VITE_BACKEND_URL` apuntando al mismo sitio.
- **Windows**: `deploy/build-windows.sh` genera el instalador NSIS dentro del contenedor
  `electronuserland/builder:wine`. La URL se configura con la variable `JARVIS_URL`.

## Uso

- **Nuevo chat**: elige agente, cuenta y modelo en el chip del compositor y escribe. El chat nace en el grupo
  seleccionado (Personal o Trabajo).
- **Retomar**: cualquier conversación de la lista, también las que empezaste en una terminal con `claude`, se abre
  con su historial reconstruido y al escribir continúa con `claude --resume`.
- **Buscar**: la caja de búsqueda encuentra palabras dentro de los mensajes (sin distinguir tildes) y salta al
  mensaje exacto resaltándolo.
- **Fijar / ocultar / archivar** desde el menú de cada chat. Los ocultos aparecen tirando con fuerza de la lista
  hacia abajo y piden su propia contraseña.
- **Ajustes**: uso de cada cuenta de Claude (ventana de 5 h y semanal), sesiones abiertas en otros dispositivos,
  avisos en el móvil y caducidad de las sesiones.

API principal (todas bajo `/api`, con `Authorization: Bearer <token>`):

```text
POST /api/login {password}                 -> {token}
GET  /api/agents                           -> agentes, cuentas y modelos
GET  /api/chats?q=&cursor=&group=          -> lista paginada
POST /api/chats {agent, model?, text?}     -> crea un chat
POST /api/chats/:id/messages {text}        -> envía un mensaje (202)
POST /api/chats/:id/answer | permission    -> responde preguntas y permisos
GET  /api/search?q=                        -> búsqueda de texto completo
WS   /api/stream?token=&since=<seq>        -> chat.upsert, message.upsert, message.delta, chat.status
```

## Estructura del repositorio

```text
server/            backend Node (TypeScript sin compilar)
  src/adapters/    Claude Code, Codex, OpenCode, OpenClaw (ACP)
  src/runner.mjs   puente que corre dentro de cada tmux
  test-adapters/   pruebas sintéticas (npm test) y banco contra los CLI reales
shared/            tipos comunes backend/web
web/               cliente React + modo demo (src/mock)
  scripts/         capturas y pruebas de interfaz con Playwright
android-app/       APK con Capacitor (sabores principal y control)
desktop-app/       app de Windows con Electron
deploy/            compilación de APK y Windows, nginx, conv-sync, CLI del móvil
docs/              portada, capturas e integraciones opcionales
```

## Decisiones técnicas

- **tmux + un runner por chat en vez de procesos hijos del backend.** Así un despliegue o un fallo del backend no
  corta ningún turno largo de un agente. El runner es tonto a propósito: solo guarda la salida en bruto con su
  offset y reenvía la entrada. Toda la lógica (y sus bugs) vive en el backend, que se puede reiniciar sin perder nada.
- **Solo el binario oficial del CLI, nunca la API con la suscripción.** Claude Code se lanza en modo
  `-p --input-format stream-json` y se habla con él con el mismo protocolo de control por stdio que usa su SDK
  (`can_use_tool`, `interrupt`). Eso permite mostrar `AskUserQuestion` como botones y permisos como tarjetas sin
  tocar tokens OAuth.
- **TypeScript ejecutado tal cual con Node 22.** El backend no tiene paso de compilación
  (`--experimental-strip-types` y un pequeño hook de resolución): se despliega copiando ficheros y `tsc` solo se usa
  para comprobar tipos.
- **Búsqueda incremental con `node:sqlite` FTS5.** Sin dependencias nativas: se indexan solo los bytes nuevos de cada
  `.jsonl` (offset por fichero), en trozos que ceden el bucle de eventos, y el índice vive en la caché de SQLite para
  responder en milisegundos.
- **Actualización en caliente de la APK.** La build de la web genera un manifiesto con el sha256 de cada fichero; el
  plugin nativo descarga solo lo que cambió, lo sirve con `setServerBasePath()` y vuelve a la versión anterior si la
  nueva no confirma que arrancó en 25 s. El origen sigue siendo `https://localhost`, así que no se pierde la sesión.

## Estado y siguientes pasos

En uso diario por su autor desde noviembre de 2026 en su servidor de casa, con el móvil y dos PCs con Windows.

- Comprobado para esta publicación: `npm run typecheck` y `npm test` del backend, las pruebas de `conv-sync`,
  la compilación de la web, el arranque del backend con una carpeta personal vacía (login, `/api/agents`,
  `/api/chats`) y la interfaz en modo demo con Playwright.
- La APK y el instalador de Windows se compilan con los scripts de `deploy/`, que necesitan un servidor con
  Android SDK / Docker; no se han vuelto a compilar para esta versión pública.
- Pendiente: un asistente de primera configuración (hoy todo va por variables de entorno), pruebas automáticas de
  la web y empaquetar el backend en una imagen de Docker.
- Está pensado para un solo usuario: no hay multiusuario ni permisos por persona.

## Licencia

MIT. Ver [LICENSE](LICENSE).

## Autor

Pau Olivé - https://pau-olive.github.io - https://github.com/pau-olive
