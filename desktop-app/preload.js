// Preload de Jarvis para Windows (sin tocar la web): abre su PROPIA conexión a /api/stream con el token de la web
// (localStorage 'jc.token') y, cuando un chat pasa de «trabajando» a idle/error, pide al proceso principal un aviso
// de Windows — lo mismo que hace el servidor con avisarFin() para el móvil (server/src/chats.ts setStatus).
// Al pulsar el aviso, el principal manda 'jarvis:abrir-chat' y aquí se navega a #/c/<id> (rutas de web/src/App.tsx).
'use strict';
const { ipcRenderer } = require('electron');

const OCUPADO = new Set(['running', 'waking_model', 'waiting_permission', 'waiting_answer']);
const estado = new Map();    // chatId -> status conocido
const chats = new Map();     // chatId -> { title, preview }
const pendientes = new Map();

// sesión compartida entre la dirección principal y las de respaldo (main.js): si esta no tiene token, coger el guardado;
// y avisar del token actual para guardarlo (también tras iniciar sesión)
if (location.protocol === 'https:') {
  try {
    if (!localStorage.getItem('jc.token')) { const t = ipcRenderer.sendSync('jarvis:token-get'); if (t) localStorage.setItem('jc.token', t); }
    const informar = () => { try { const t = localStorage.getItem('jc.token'); if (t) ipcRenderer.send('jarvis:token-set', t); } catch { /* */ } };
    informar(); setInterval(informar, 10000);
  } catch { /* sin almacenamiento */ }
}

ipcRenderer.on('jarvis:abrir-chat', (_e, id) => {
  if (typeof id === 'string' && id) location.hash = `#/c/${encodeURIComponent(id)}`;
});

function avisar(chatId, nuevo, detalle) {
  clearTimeout(pendientes.get(chatId));
  // un instante de margen para que llegue el chat.upsert con el preview final
  pendientes.set(chatId, setTimeout(() => {
    pendientes.delete(chatId);
    if (OCUPADO.has(estado.get(chatId))) return;   // ha vuelto a arrancar: ya avisará al acabar
    const c = chats.get(chatId) || {};
    const ok = nuevo !== 'error';
    ipcRenderer.send('jarvis:aviso', {
      chat: chatId, ok,
      titulo: c.title || 'Chat',
      texto: ok ? (c.preview || 'Ha terminado.') : `No terminó bien: ${detalle || 'Error'}`,
    });
  }, 1200));
}

function cambio(chatId, nuevo, detalle) {
  const antes = estado.get(chatId);
  estado.set(chatId, nuevo);
  if (antes && OCUPADO.has(antes) && (nuevo === 'idle' || nuevo === 'error')) avisar(chatId, nuevo, detalle);
}

function evento(ev) {
  if (!ev || typeof ev !== 'object') return;
  if (ev.type === 'chat.upsert' && ev.chat?.id) {
    chats.set(ev.chat.id, { title: ev.chat.title, preview: ev.chat.preview });
    if (ev.chat.status) cambio(ev.chat.id, ev.chat.status);
  } else if (ev.type === 'chat.status' && ev.chatId) {
    cambio(ev.chatId, ev.status, ev.detail);
  } else if (ev.type === 'chat.delete' && ev.chatId) {
    estado.delete(ev.chatId); chats.delete(ev.chatId);
  }
}

// conexión propia al stream (solo si la página es la web de Jarvis, no la página local «sin conexión»)
if (location.protocol === 'https:' || location.protocol === 'http:') {
  let ultimo = 0, intento = 0, ws = null, timer;
  const token = () => { try { return localStorage.getItem('jc.token') || ''; } catch { return ''; } };
  const programar = (ms) => { clearTimeout(timer); timer = setTimeout(abrir, ms); };
  function abrir() {
    const t = token();
    if (!t) { programar(5000); return; }   // aún sin iniciar sesión
    const base = location.origin.replace(/^http/, 'ws');
    try { ws = new WebSocket(`${base}/api/stream?token=${encodeURIComponent(t)}${ultimo ? `&since=${ultimo}` : ''}`); }
    catch { programar(5000); return; }
    ws.onopen = () => {
      intento = 0;
      // estado de partida de los chats recientes (para avisar también de los que ya estaban trabajando al abrir)
      fetch(`${location.origin}/api/chats`, { headers: { Authorization: `Bearer ${t}` } })
        .then((r) => (r.ok ? r.json() : null))
        .then((j) => {
          for (const c of j?.items || []) {
            if (!c?.id) continue;
            if (!chats.has(c.id)) chats.set(c.id, { title: c.title, preview: c.preview });
            if (!estado.has(c.id)) estado.set(c.id, c.status);
          }
        })
        .catch(() => {});
    };
    ws.onmessage = (m) => {
      try { const ev = JSON.parse(String(m.data)); if (typeof ev.seq === 'number') ultimo = Math.max(ultimo, ev.seq); evento(ev); } catch { /* */ }
    };
    ws.onclose = (e) => {
      ws = null;
      const espera = e.code === 4401 || e.code === 1008 ? 15000 : Math.min(30000, 1000 * 2 ** intento++) + Math.random() * 500;
      programar(espera);
    };
    ws.onerror = () => { try { ws?.close(); } catch { /* */ } };
  }
  window.addEventListener('online', () => { if (!ws) { intento = 0; programar(0); } });
  programar(1500);
}
