// Jarvis para Windows: ventana propia que abre la web de Jarvis Chats (siempre la versión publicada, sin reinstalar).
// - una sola instancia (el segundo arranque trae al frente la ventana abierta)
// - recuerda tamaño, posición y si estaba maximizada (userData/ventana.json)
// - sesión persistente (perfil por defecto de Electron: localStorage y cookies se guardan en disco)
// - enlaces de fuera de la app → navegador del sistema
// - avisos de Windows cuando una IA termina (los detecta preload.js escuchando /api/stream)
'use strict';
const { app, BrowserWindow, Notification, Menu, shell, ipcMain, screen, session, nativeTheme, net, powerMonitor } = require('electron');
const path = require('path');
const fs = require('fs');

const URL_APP = process.env.JARVIS_URL || require('./package.json').jarvisUrl || 'https://chats.example.com/';
const ORIGEN = new URL(URL_APP).origin;
// la página «sin conexión» navega aquí para pedir otro intento (lo intercepta will-navigate)
const URL_REINTENTAR = 'https://jarvis-reintentar.invalid/';
const APP_ID = 'com.pauolive.jarvischats.desktop';   // = appId de electron-builder (los avisos de Windows lo necesitan)

if (!app.requestSingleInstanceLock()) { app.quit(); process.exit(0); }
// el servidor sabe desde qué equipo escribe Pau («[Le hablo desde: <equipo>]» para la IA, server/src/equipo.ts)
app.userAgentFallback = `${app.userAgentFallback} JarvisEquipo/${require('os').hostname().replace(/[^A-Za-z0-9._-]/g, '')}`;
app.setAppUserModelId(APP_ID);

let win = null;
const ficheroVentana = () => path.join(app.getPath('userData'), 'ventana.json');

function leerVentana() {
  try {
    const v = JSON.parse(fs.readFileSync(ficheroVentana(), 'utf8'));
    // que siga cayendo dentro de alguna pantalla (por si se quitó un monitor)
    const visible = screen.getAllDisplays().some(({ workArea: a }) =>
      v.x < a.x + a.width - 80 && v.x + v.width > a.x + 80 && v.y >= a.y - 10 && v.y < a.y + a.height - 60);
    if (v.width >= 360 && v.height >= 400 && visible) return v;
  } catch { /* primera vez o fichero roto */ }
  return { width: 1280, height: 860 };
}

function guardarVentana() {
  if (!win || win.isDestroyed()) return;
  const b = win.getNormalBounds();
  try { fs.writeFileSync(ficheroVentana(), JSON.stringify({ ...b, maximized: win.isMaximized() })); } catch { /* */ }
}

// ---- respaldo cuando el dominio principal está bloqueado (p. ej. cortafuegos que vetan «Dynamic DNS») ----
// El servidor publica en /api/alternativas otras direcciones suyas (túnel de Cloudflare, server/tunel-url.sh). Se
// guardan cada vez que se conecta; al arrancar (o si falla la carga) se prueba la principal y, si no, las alternativas.
const ficheroAlt = () => path.join(app.getPath('userData'), 'alternativas.json');
const leerAlt = () => { try { const a = JSON.parse(fs.readFileSync(ficheroAlt(), 'utf8')); return Array.isArray(a) ? a.filter((x) => typeof x === 'string') : []; } catch { return []; } };
const guardarAlt = (a) => { try { fs.writeFileSync(ficheroAlt(), JSON.stringify(a.slice(0, 4))); } catch { /* */ } };
let origenActual = ORIGEN;

/** Pide /api/alternativas; si contesta JSON válido, esa dirección funciona (una página de bloqueo no cuenta). */
async function sondear(origen, ms) {
  try {
    const r = await net.fetch(`${origen}/api/alternativas`, { cache: 'no-store', signal: AbortSignal.timeout(ms) });
    if (!r.ok) return null;
    const j = await r.json();
    return Array.isArray(j.bases) ? j.bases.filter((b) => typeof b === 'string' && /^https:\/\/[a-z0-9.-]+$/i.test(b)) : [];
  } catch { return null; }
}

async function elegirOrigen() {
  for (const o of [ORIGEN, ...leerAlt().filter((x) => x !== ORIGEN)]) {
    const lista = await sondear(o, o === ORIGEN ? 6000 : 10000);
    if (lista) { if (lista.length) guardarAlt(lista); return o; }
  }
  return null;
}

let cargando = false;
async function cargar() {
  if (cargando || !win || win.isDestroyed()) return;
  cargando = true;
  try {
    const o = await elegirOrigen();
    if (!win || win.isDestroyed()) return;
    if (o) { origenActual = o; win.loadURL(o === ORIGEN ? URL_APP : `${o}/`); }
    else win.loadFile(path.join(__dirname, 'sin-conexion.html'), { query: { url: URL_REINTENTAR } });
  } finally { cargando = false; }
}

// Vigilante: si la dirección en uso deja de responder (cambio de wifi, túnel caído…), salta sola a otra que funcione
// (primero la principal). Desde «sin conexión» también reintenta solo. No recarga mientras la actual vaya bien.
async function vigilar() {
  if (!win || win.isDestroyed() || cargando) return;
  if (win.webContents.getURL().startsWith('file:')) { void cargar(); return; }
  if (await sondear(origenActual, 8000)) return;
  if (await sondear(origenActual, 8000)) return;   // dos fallos seguidos, por si fue un instante
  void cargar();
}

const origenes = () => new Set([ORIGEN, origenActual, ...leerAlt()]);
const esDeLaApp = (u) => { try { return origenes().has(new URL(u).origin); } catch { return false; } };
const abrirFuera = (u) => { if (/^(https?|mailto|tel):/i.test(u)) shell.openExternal(u).catch(() => {}); };

// Barra de título integrada (sin el marco de Windows): los botones de minimizar/maximizar/cerrar van EN la misma fila que
// las cabeceras de la app (lista y chat), del color de la app. Las cabeceras hacen de barra (se arrastran; doble clic
// maximiza) y la de la derecha deja sitio a los botones. Sin franja vacía arriba (--sat a 0, como en escritorio).
const ALTO_BARRA = 52;
const colorBarra = () => (nativeTheme.shouldUseDarkColors
  ? { color: '#1d1c1a', symbolColor: '#c3beb3', height: ALTO_BARRA }     // --bg / --text-2 del tema oscuro
  : { color: '#f6f4ef', symbolColor: '#57524a', height: ALTO_BARRA });   // --bg / --text-2 del tema claro
// ancho que ocupan los botones de Windows (Window Controls Overlay); si no se sabe, 150 px
const BOTONES = 'calc(100vw - env(titlebar-area-x, 0px) - env(titlebar-area-width, calc(100vw - 150px)))';
const CSS_BARRA = `
  html:root { --sat: 0px !important; }
  .cl-head, .chat-head { -webkit-app-region: drag; min-height: ${ALTO_BARRA}px !important; padding-top: 0 !important; padding-bottom: 0 !important; }
  .cl-head :is(button, a, input, select, [role=button]), .chat-head :is(button, a, input, select, [role=button]) { -webkit-app-region: no-drag; }
  .chat-head, .chatlist.is-mobile .cl-head { padding-right: calc(${BOTONES} + 6px) !important; }
  /* el título del chat es un botón (selector de modelo) que ocupaba TODA la fila: que mida lo que su texto y el resto
     de la cabecera quede libre para coger la ventana */
  .chat-head .chat-head-mid { flex: 0 1 auto !important; margin: 0 auto; max-width: calc(100% - 100px); }
  /* pantallas sin cabecera (inicio de sesión, cargando…): franja arriba para coger la ventana */
  body:not(:has(.cl-head, .chat-head))::before { content: ''; position: fixed; top: 0; left: 0; right: ${BOTONES}; height: ${ALTO_BARRA}px; -webkit-app-region: drag; z-index: 2147483647; }
  html:not(:has(#root))::before { content: ''; position: fixed; top: 0; left: 0; right: 0; height: ${ALTO_BARRA}px; -webkit-app-region: drag; }
`;

function crearVentana() {
  const v = leerVentana();
  win = new BrowserWindow({
    x: v.x, y: v.y, width: v.width, height: v.height, minWidth: 360, minHeight: 400,
    title: 'Jarvis', backgroundColor: '#1d1c1a', show: false,
    icon: path.join(__dirname, 'build', 'icon.ico'),
    autoHideMenuBar: true,
    titleBarStyle: 'hidden', titleBarOverlay: colorBarra(),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: true,
    },
  });
  if (v.maximized) win.maximize();
  win.once('ready-to-show', () => win.show());
  // en cada carga (web de Jarvis o página «sin conexión»): hueco arriba para los botones y franja para arrastrar
  win.webContents.on('did-finish-load', () => { win.webContents.insertCSS(CSS_BARRA).catch(() => {}); });
  nativeTheme.on('updated', () => { if (win && !win.isDestroyed()) win.setTitleBarOverlay(colorBarra()); });

  let t;
  const programarGuardado = () => { clearTimeout(t); t = setTimeout(guardarVentana, 500); };
  win.on('resize', programarGuardado);
  win.on('move', programarGuardado);
  win.on('close', guardarVentana);
  win.on('focus', () => win.flashFrame(false));

  // enlaces: los de la app se quedan dentro; el resto, al navegador
  // (ventanas nuevas —target=_blank, window.open— van siempre al navegador; las descargas con `download` usan el diálogo de guardar)
  win.webContents.setWindowOpenHandler(({ url }) => { abrirFuera(url); return { action: 'deny' }; });
  // Navegación fuera de la web → navegador. Soltar un archivo que la web no recoja haría que Chromium navegase a
  // file:///…: se bloquea (sin abrir nada), así la ventana nunca se pierde. Los File del drop llegan a la web como en
  // cualquier navegador (contextIsolation, sin nodeIntegration), también carpetas (webkitGetAsEntry).
  // (la página local «sin conexión» se carga con loadFile, que no pasa por aquí)
  const fuera = (e, url) => {
    if (url.startsWith(URL_REINTENTAR)) { e.preventDefault(); void cargar(); return; }
    if (esDeLaApp(url)) return;
    e.preventDefault();
    if (!url.startsWith('file:')) abrirFuera(url);
  };
  win.webContents.on('will-navigate', fuera);
  win.webContents.on('will-redirect', fuera);

  // sin conexión: página local con «Reintentar» (y reintento suave cada 15 s)
  win.webContents.on('did-fail-load', (_e, code, _desc, url, esPrincipal) => {
    if (!esPrincipal || code === -3) return;   // -3 = cancelada (navegación normal)
    if (url.startsWith('file:')) return;
    void cargar();   // otra dirección que funcione o, si ninguna, la página «sin conexión»
  });

  // atajos (no hay barra de menús): F5/Ctrl+R recargar, Ctrl +/-/0 zoom, F12 herramientas
  win.webContents.on('before-input-event', (e, i) => {
    if (i.type !== 'keyDown') return;
    const wc = win.webContents, ctrl = i.control || i.meta;
    if (i.key === 'F5' || (ctrl && i.key.toLowerCase() === 'r')) { e.preventDefault(); i.shift ? wc.reloadIgnoringCache() : wc.reload(); }
    else if (ctrl && (i.key === '+' || i.key === '=')) { e.preventDefault(); wc.setZoomLevel(Math.min(wc.getZoomLevel() + 0.5, 4)); }
    else if (ctrl && i.key === '-') { e.preventDefault(); wc.setZoomLevel(Math.max(wc.getZoomLevel() - 0.5, -3)); }
    else if (ctrl && i.key === '0') { e.preventDefault(); wc.setZoomLevel(0); }
    else if (i.key === 'F12' || (ctrl && i.shift && i.key.toLowerCase() === 'i')) { e.preventDefault(); wc.toggleDevTools(); }
  });

  // menú contextual mínimo: copiar/pegar y corrector
  win.webContents.on('context-menu', (_e, p) => {
    const items = [];
    for (const s of p.dictionarySuggestions || []) items.push({ label: s, click: () => win.webContents.replaceMisspelling(s) });
    if (items.length) items.push({ type: 'separator' });
    if (p.linkURL && !esDeLaApp(p.linkURL)) items.push({ label: 'Abrir enlace en el navegador', click: () => abrirFuera(p.linkURL) }, { type: 'separator' });
    if (p.isEditable) items.push({ role: 'cut', label: 'Cortar' }, { role: 'copy', label: 'Copiar' }, { role: 'paste', label: 'Pegar' }, { role: 'selectAll', label: 'Seleccionar todo' });
    else if (p.selectionText) items.push({ role: 'copy', label: 'Copiar' });
    if (items.length) Menu.buildFromTemplate(items).popup({ window: win });
  });

  void cargar();
}

function traerAlFrente() {
  if (!win || win.isDestroyed()) { crearVentana(); return; }
  if (win.isMinimized()) win.restore();
  win.show(); win.focus();
}

// ---- avisos de Windows («tu IA ha terminado») ----
const avisosVivos = new Map();   // chatId -> Notification (el siguiente del mismo chat sustituye al anterior)
ipcMain.on('jarvis:aviso', (_e, a) => {
  if (!a || typeof a.chat !== 'string') return;
  if (win && !win.isDestroyed() && win.isFocused() && !win.isMinimized()) return;   // la estás mirando: ya lo ves
  if (!Notification.isSupported()) return;
  try { avisosVivos.get(a.chat)?.close(); } catch { /* */ }
  const n = new Notification({
    title: (a.ok ? '✓ ' : '⚠ ') + String(a.titulo || 'Chat').slice(0, 120),
    body: String(a.texto || 'Ha terminado.').slice(0, 300),
    icon: path.join(__dirname, 'build', 'icon.png'),
  });
  n.on('click', () => {
    traerAlFrente();
    win?.webContents.send('jarvis:abrir-chat', a.chat);
  });
  n.on('close', () => { if (avisosVivos.get(a.chat) === n) avisosVivos.delete(a.chat); });
  avisosVivos.set(a.chat, n);
  n.show();
  if (win && !win.isDestroyed()) win.flashFrame(true);
});

// ---- la sesión (token) es por dirección: se comparte entre la principal y las de respaldo para no pedir la contraseña ----
const ficheroSesion = () => path.join(app.getPath('userData'), 'sesion.json');
let tokenGuardado = (() => { try { return JSON.parse(fs.readFileSync(ficheroSesion(), 'utf8')).t || ''; } catch { return ''; } })();
ipcMain.on('jarvis:token-get', (e) => { e.returnValue = esDeLaApp(e.senderFrame?.url || '') ? tokenGuardado : ''; });
ipcMain.on('jarvis:token-set', (e, t) => {
  if (typeof t !== 'string' || !t || t === tokenGuardado || !esDeLaApp(e.senderFrame?.url || '')) return;
  tokenGuardado = t;
  try { fs.writeFileSync(ficheroSesion(), JSON.stringify({ t }), { mode: 0o600 }); } catch { /* */ }
});

app.on('second-instance', traerAlFrente);

app.whenReady().then(() => {
  Menu.setApplicationMenu(null);
  // permisos que pide la web (micrófono para dictar, cámara para «Hacer foto», portapapeles, avisos): solo a la propia web
  const ses = session.defaultSession;
  ses.setPermissionRequestHandler((wc, permiso, cb, info) => {
    const ok = esDeLaApp(info?.requestingUrl || wc.getURL());
    cb(ok && ['media', 'notifications', 'clipboard-read', 'clipboard-sanitized-write', 'fullscreen', 'fileSystem'].includes(permiso));
  });
  ses.setPermissionCheckHandler((_wc, _permiso, origen) => esDeLaApp(origen || ''));
  try { ses.setSpellCheckerLanguages(['es-ES', 'ca', 'en-US'].filter((l) => ses.availableSpellCheckerLanguages.includes(l))); } catch { /* */ }
  crearVentana();
  setInterval(() => { void vigilar(); }, 30_000);
  powerMonitor.on('resume', () => setTimeout(() => { void vigilar(); }, 3000));   // al despertar, la red puede ser otra
});

app.on('window-all-closed', () => app.quit());
