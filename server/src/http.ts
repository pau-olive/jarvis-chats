// API REST + WebSocket + estáticos de la web.
import { equipoDePeticion, nombreSesion } from './equipo.ts';
import * as sesiones from './sesiones.ts';
import { equiposControlados } from './equipos.ts';
import { zipPath, zipDisponible, enlaceVincular, rotarCodigo, codigoOk } from './enrolar.ts';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { WebSocketServer, type WebSocket } from 'ws';
import { config, attachmentsDir } from './config.ts';
import { movilUpgrade, comando as comandoMovil, estadoMovil, subirDesdeMovil, bajarAlMovil } from './movil.ts';
import { mimeDe, IMAGEN_SEGURA, nombreSeguro, nombreRelativo, idAdjunto, urlAdjuntoServidor, firmaAdjuntoOk } from './archivos.ts';
import { bus } from './bus.ts';
import { actividad, olvidar, esMovilUA, equipoCorto, estadoEscritorio, guardarPreferenciasAvisos } from './escritorio.ts';
import { chats, isGroup } from './chats.ts';
import type { ChatGroup } from '../../shared/types.ts';
import { extForMime } from './util.ts';
import { listTargets, adapterErrors } from './adapters/index.ts';
import { history } from './history.ts';
import { searchIndex } from './search.ts';
import { sleep } from './util.ts';
import { systemInfo, invalidateSystem } from './system.ts';
import { usageOf, usageAll } from './usage.ts';
import { comandosPara } from './comandos.ts';
import { preferenciasRotacion, guardarPreferenciasRotacion } from './rotacion.ts';
import { transcribir, prepararVoz } from './transcribir.ts';
import * as ocultos from './ocultos.ts';

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.ico': 'image/x-icon',
  '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.webmanifest': 'application/manifest+json',
  '.txt': 'text/plain; charset=utf-8', '.map': 'application/json',
  // pdf.js empaquetado: sus .wasm (imágenes raras de los PDF) y sus fuentes base, que la web sirve desde /pdf-wasm y /pdf-fonts
  '.wasm': 'application/wasm', '.pfb': 'application/octet-stream',
};

function safeEq(a: string, b: string): boolean {
  const ha = crypto.createHash('sha256').update(a).digest();
  const hb = crypto.createHash('sha256').update(b).digest();
  return crypto.timingSafeEqual(ha, hb);
}

function tokenOk(tok: string | null | undefined): boolean {
  if (!tok) return false;
  // token maestro compartido (JC_TOKENS) O un token de sesión de un dispositivo (sesiones.ts)
  return config.tokens.some((t) => safeEq(t, tok)) || sesiones.validar(tok) != null;
}

const ipDe = (req: http.IncomingMessage) => String(req.headers['x-real-ip'] || req.socket.remoteAddress || '?');

function send(res: http.ServerResponse, status: number, body?: unknown) {
  if (body === undefined) { res.writeHead(status); res.end(); return; }
  const data = JSON.stringify(body);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(data);
}

async function readBody(req: http.IncomingMessage, maxBytes = 2 * 1024 * 1024): Promise<any> {
  const chunks: Buffer[] = [];
  let n = 0;
  for await (const c of req) {
    n += (c as Buffer).length;
    if (n > maxBytes) throw Object.assign(new Error('Cuerpo demasiado grande'), { status: 413 });
    chunks.push(c as Buffer);
  }
  if (!n) return {};
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw Object.assign(new Error('JSON inválido'), { status: 400 }); }
}

const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
/** Cuerpo máximo admitido en /upload: la imagen en base64 pesa ~1.37x el original, más margen para el JSON alrededor. */
const MAX_UPLOAD_BODY = Math.ceil(MAX_IMAGE_BYTES * 1.4) + 4096;

// ---- Adjuntos (imágenes y documentos): límites, extensiones y servicio del fichero guardado ----
// Carpeta compartida: attachmentsDir(id) = chatDir(id)/attachments. El id de cada adjunto SIEMPRE incluye
// su extensión (p. ej. "<uuid>.png"), así que el fichero en disco es exactamente attachmentsDir(id)/<attId>.
const DOC_MIME_LIMITS: Record<string, number> = {
  'application/pdf': 15 * 1024 * 1024,
  'text/plain': 2 * 1024 * 1024,
  'text/markdown': 2 * 1024 * 1024,
  'text/csv': 2 * 1024 * 1024,
};
const DOC_EXT: Record<string, string> = { 'application/pdf': 'pdf', 'text/plain': 'txt', 'text/markdown': 'md', 'text/csv': 'csv' };
const ATTACHMENT_CONTENT_TYPE: Record<string, string> = {
  '.pdf': 'application/pdf', '.txt': 'text/plain; charset=utf-8', '.md': 'text/markdown; charset=utf-8', '.csv': 'text/csv; charset=utf-8',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif',
};

function serveAttachment(req: http.IncomingMessage, res: http.ServerResponse, chatId: string, attId: string, url: URL) {
  if (!/^[A-Za-z0-9._-]+$/.test(attId) || attId.includes('..')) return send(res, 400, { error: 'Adjunto inválido' });
  const file = path.join(attachmentsDir(chatId), attId);
  let st: fs.Stats;
  try { st = fs.statSync(file); if (!st.isFile()) throw new Error('no es fichero'); } catch { return send(res, 404, { error: 'Adjunto no encontrado' }); }
  const mime = ATTACHMENT_CONTENT_TYPE[path.extname(attId).toLowerCase()] || mimeDe(attId);
  // seguro: solo las imágenes «inertes» y el PDF se enseñan dentro de la página; todo lo demás (html, svg, js…) se DESCARGA
  // 19/11/2026: con ?ver=1 («Abrir en una pestaña» del panel de documentos) el PDF se abre en el visor
  // del navegador (sin el CSP sandbox, con el que Chrome no lo pinta) y lo que es texto (txt, md, csv,
  // json, ipynb, código…) se enseña como texto plano. Sin ?ver=1 sigue igual: se descarga.
  const ver = url.searchParams.get('ver') === '1';
  const esPdf = mime === 'application/pdf';
  const esTexto = mime.startsWith('text/') || /json|javascript|xml|x-ipynb|x-python|x-sh|yaml|toml/.test(mime)
    || /\.(ipynb|json|txt|md|csv|tsv|py|js|ts|tsx|jsx|sh|sql|yaml|yml|toml|log|tex|ini|cfg|xml|html?|css|svg)$/i.test(attId);
  const enLinea = IMAGEN_SEGURA.test(mime) || (ver && (esPdf || esTexto));
  const nombre = nombreSeguro(url.searchParams.get('n') || attId);
  const cab: http.OutgoingHttpHeaders = {
    'Content-Type': ver && esPdf ? mime : ver && esTexto ? 'text/plain; charset=utf-8'
      : enLinea ? mime : (mime.startsWith('text/') ? 'text/plain; charset=utf-8' : (mime.startsWith('image/') ? 'application/octet-stream' : mime)),
    'Content-Disposition': `${enLinea ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(nombre)}`,
    'X-Content-Type-Options': 'nosniff',
    ...(ver && esPdf ? {} : { 'Content-Security-Policy': "sandbox; default-src 'none'" }),
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'private, max-age=31536000, immutable',
  };
  // Range (reanudar descargas grandes, vídeo/audio): bytes=a-b | a- | -n
  const rg = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range || ''));
  if (rg && (rg[1] || rg[2])) {
    let ini = rg[1] ? Number(rg[1]) : Math.max(0, st.size - Number(rg[2]));
    let fin = rg[1] && rg[2] ? Math.min(Number(rg[2]), st.size - 1) : st.size - 1;
    if (!(ini <= fin) || ini >= st.size) { res.writeHead(416, { 'Content-Range': `bytes */${st.size}` }); return res.end(); }
    res.writeHead(206, { ...cab, 'Content-Range': `bytes ${ini}-${fin}/${st.size}`, 'Content-Length': fin - ini + 1 });
    if (req.method === 'HEAD') return res.end();
    const rs = fs.createReadStream(file, { start: ini, end: fin }); rs.on('error', () => res.destroy()); res.on('close', () => rs.destroy()); return void rs.pipe(res);
  }
  res.writeHead(200, { ...cab, 'Content-Length': st.size });
  if (req.method === 'HEAD') return res.end();
  const rs = fs.createReadStream(file); rs.on('error', () => res.destroy()); res.on('close', () => rs.destroy());
  rs.pipe(res);
}

// Sirve el paquete de enrolado (Jarvis-Evento.zip) como descarga. Lo usan /api/enrolar-pc (autenticado)
// y /api/vincular (enlace con código, sin sesión).
function servirZipEnrolar(req: http.IncomingMessage, res: http.ServerResponse, m: string) {
  const zip = zipPath();
  let st: fs.Stats;
  try { st = fs.statSync(zip); } catch { return send(res, 404, { error: 'Paquete de enrolado no disponible' }); }
  res.writeHead(200, {
    'Content-Type': 'application/zip',
    'Content-Disposition': "attachment; filename*=UTF-8''Jarvis-Evento.zip",
    'Content-Length': st.size,
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'no-store',
  });
  if (m === 'HEAD') return res.end();
  const rs = fs.createReadStream(zip); rs.on('error', () => res.destroy()); res.on('close', () => rs.destroy());
  return void rs.pipe(res);
}

function cors(req: http.IncomingMessage, res: http.ServerResponse) {
  res.setHeader('X-Content-Type-Options', 'nosniff'); res.setHeader('Referrer-Policy', 'no-referrer'); res.setHeader('X-Frame-Options', 'DENY');
  // La APK (Capacitor) carga la web desde https://localhost: se autentica por Bearer, sin cookies.
  const o = req.headers.origin;
  if (o && ALLOWED_ORIGINS.has(o)) res.setHeader('Access-Control-Allow-Origin', o);
  res.setHeader('Vary', 'Origin');
  res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type, X-File-Mime, Range');
  res.setHeader('Access-Control-Expose-Headers', 'Content-Range, Content-Length, Accept-Ranges');   // el visor de zip lee por trozos
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, DELETE, OPTIONS');
  res.setHeader('Access-Control-Max-Age', '600');
}

// Orígenes de la APK (Capacitor) y desarrollo local; la web servida aquí es mismo origen.
const ALLOWED_ORIGINS = new Set(['https://localhost', 'capacitor://localhost', 'http://localhost', 'http://localhost:5173',
  ...(process.env.JC_CORS_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean)]);

/** ~/.jarvis-chats/alternativas.json ({"bases":["https://….trycloudflare.com"]}): lo escribe server/tunel-url.sh */
function alternativas(): string[] {
  try {
    const j = JSON.parse(fs.readFileSync(path.join(config.dataDir, 'alternativas.json'), 'utf8')) as { bases?: unknown };
    return Array.isArray(j.bases) ? j.bases.filter((b): b is string => typeof b === 'string' && /^https:\/\/[a-z0-9.-]+$/i.test(b)) : [];
  } catch { return []; }
}

let failedLogins = 0;
/** intentos de login fallidos por IP (X-Real-IP de nginx): 8 fallos → 10 minutos de bloqueo */
const fallos = new Map<string, { n: number; hasta: number }>();

async function api(req: http.IncomingMessage, res: http.ServerResponse, url: URL) {
  const p = url.pathname;
  const m = req.method || 'GET';

  if (p === '/api/health') return send(res, 200, { ok: true, historyReady: history.ready });
  // Otras direcciones por las que se llega a este mismo servidor (túnel de Cloudflare para redes que bloquean el DNS dinámico,
  // p. ej. el wifi de un centro de estudios). Sin sesión: la app la pide para saber a dónde saltar si la principal no responde.
  if (p === '/api/alternativas' && m === 'GET') return send(res, 200, { bases: alternativas() });

  // Adjuntos con firma propia (`s=`): se abren sin el token maestro (así no viaja en la URL ni queda en los logs de nginx)
  const mf = p.match(/^\/api\/chats\/([A-Za-z0-9._-]+)\/attachments\/([A-Za-z0-9._-]+)$/);
  if (mf && (m === 'GET' || m === 'HEAD') && firmaAdjuntoOk(mf[1], mf[2], url.searchParams.get('s'))) return serveAttachment(req, res, mf[1], mf[2], url);
  const mb = /^\/api\/movil\/bajar\/([\w-]{10,64})$/.exec(p);
  if (mb && m === 'GET') { if (!bajarAlMovil(req, res, mb[1])) send(res, 404, { error: 'Enlace caducado' }); return; }
  // Enlace de emparejamiento (se abre en un PC nuevo, SIN sesión): descarga el paquete si el código es válido.
  if (p === '/api/vincular' && (m === 'GET' || m === 'HEAD')) {
    if (!codigoOk(url.searchParams.get('c'))) return send(res, 404, { error: 'Enlace no válido' });
    return servirZipEnrolar(req, res, m);
  }

  if (p === '/api/login' && m === 'POST') {
    const body = await readBody(req);
    const pw = typeof body.password === 'string' ? body.password : '';
    const ip = ipDe(req);
    const ft = fallos.get(ip) ?? { n: 0, hasta: 0 };
    if (Date.now() < ft.hasta) return send(res, 429, { error: 'Demasiados intentos: espera unos minutos' });
    if (!config.password || !safeEq(pw, config.password)) {
      ft.n++; if (ft.n >= 8) { ft.hasta = Date.now() + 10 * 60_000; ft.n = 0; } fallos.set(ip, ft);
      failedLogins++;
      await sleep(Math.min(5000, 500 * ft.n + 500));
      return send(res, 401, { error: 'Contraseña incorrecta' });
    }
    fallos.delete(ip);
    failedLogins = 0;
    // Cada dispositivo recibe su PROPIO token (revocable por separado desde Ajustes).
    const token = sesiones.crear(nombreSesion(req), ip, String(req.headers['user-agent'] || ''));
    return send(res, 200, { token });
  }

  const auth = req.headers.authorization || '';
  const tok = auth.startsWith('Bearer ') ? auth.slice(7).trim() : url.searchParams.get('token');
  if (!tokenOk(tok)) return send(res, 401, { error: 'No autorizado' });
  // si es un token de sesión de un dispositivo, apuntamos su última actividad (nombre/IP al día)
  const ses = sesiones.validar(tok);
  if (ses) sesiones.tocar(ses, nombreSesion(req), ipDe(req));

  // ---- dispositivos: equipos que controla la IA + sesiones de login (ver y «echar») ----
  if (p === '/api/dispositivos' && m === 'GET') {
    return send(res, 200, { equipos: await equiposControlados(), sesiones: sesiones.verLista(tok), ajustes: sesiones.verAjustes(), propia: !!ses });
  }
  // Descargar el paquete que da el control de un PC nuevo a Jarvis (lo abre doble clic en Windows).
  // Autenticado (ya pasó el tokenOk de arriba); el enlace lleva ?token= para poder descargarlo con un clic.
  if (p === '/api/enrolar-pc' && (m === 'GET' || m === 'HEAD')) return servirZipEnrolar(req, res, m);
  // Info para vincular más PCs: enlace (código no adivinable) para abrir en el PC nuevo + si hay paquete.
  if (p === '/api/enrolar-info' && m === 'GET') return send(res, 200, { disponible: zipDisponible(), enlace: enlaceVincular() });
  if (p === '/api/enrolar-info/rotar' && m === 'POST') { rotarCodigo(); return send(res, 200, { enlace: enlaceVincular() }); }
  // Caducidad de UNA sesión concreta (duración por dispositivo)
  if (p === '/api/sesiones/caducidad' && m === 'POST') {
    const b = await readBody(req);
    if (typeof b.id !== 'string' || !b.id) return send(res, 400, { error: 'Falta id' });
    return send(res, 200, sesiones.setCaducidadSesion(b.id, b.caducaMs));
  }
  if (p === '/api/sesiones/revocar' && m === 'POST') {
    const b = await readBody(req);
    if (typeof b.id !== 'string' || !b.id) return send(res, 400, { error: 'Falta id' });
    return send(res, 200, { ok: sesiones.revocar(b.id) });
  }
  // «Cerrar sesión» en este dispositivo: su token deja de valer también en el servidor
  if (p === '/api/sesiones/salir' && m === 'POST') return send(res, 200, { ok: ses ? sesiones.revocar(ses.id) : false });
  if (p === '/api/sesiones/revocar-otras' && m === 'POST') return send(res, 200, { cerradas: sesiones.revocarOtras(tok) });
  if (p === '/api/sesiones/ajustes' && m === 'PUT') return send(res, 200, sesiones.guardarAjustes(await readBody(req)));
  // un navegador que aún usa el token maestro compartido lo cambia por una sesión propia (sale en la lista y caduca)
  if (p === '/api/sesiones/canjear' && m === 'POST') {
    if (ses) return send(res, 200, { token: null });
    return send(res, 200, { token: sesiones.crear(nombreSesion(req), ipDe(req), String(req.headers['user-agent'] || '')) });
  }

  if (p === '/api/agents' && m === 'GET') {
    return send(res, 200, await listTargets(url.searchParams.get('refresh') === '1'));
  }
  if (p === '/api/adapters' && m === 'GET') return send(res, 200, { errors: adapterErrors });

  if (p === '/api/usage' && m === 'GET') return send(res, 200, await usageOf(url.searchParams.get('account') || '', url.searchParams.get('force') === '1'));
  if (p === '/api/comandos' && m === 'GET') {
    // comandos de barra del chat (desplegable al escribir «/»): los de Jarvis + los de Claude Code/skills de esa cuenta
    const c = chats.get(url.searchParams.get('chat') || '');
    const kind = c?.kind || (url.searchParams.get('agent') || 'claude:').split(':')[0];
    const cuenta = c?.account || (url.searchParams.get('agent') || '').split(':')[1] || undefined;
    return send(res, 200, { comandos: await comandosPara(kind, cuenta) });
  }
  if (p === '/api/usage/all' && m === 'GET') return send(res, 200, { cuentas: await usageAll(url.searchParams.get('force') === '1') });
  if (p === '/api/system' && m === 'GET') return send(res, 200, await systemInfo());

  // ---- el móvil como dispositivo (movil.ts) ----
  if (p === '/api/movil/estado' && m === 'GET') return send(res, 200, estadoMovil());
  // ¿se avisa al móvil si Pau está usando un ordenador? (escritorio.ts)
  if (p === '/api/rotacion' && m === 'GET') return send(res, 200, preferenciasRotacion());
  if (p === '/api/rotacion' && m === 'PUT') return send(res, 200, guardarPreferenciasRotacion(await readBody(req)));
  if (p === '/api/avisos' && m === 'GET') return send(res, 200, estadoEscritorio());
  if (p === '/api/avisos' && m === 'PUT') return send(res, 200, guardarPreferenciasAvisos(await readBody(req)));
  if (p === '/api/movil/cmd' && m === 'POST') {
    const b = await readBody(req, 64 * 1024 * 1024);
    if (typeof b.cmd !== 'string' || !b.cmd) return send(res, 400, { error: 'Falta cmd' });
    req.setTimeout(0);
    return send(res, 200, await comandoMovil(b.cmd, b.args && typeof b.args === 'object' ? b.args : {}, { timeout: b.timeout, movil: b.movil, chat: b.chat }));
  }
  if (p === '/api/movil/subir' && m === 'POST') return send(res, 200, await subirDesdeMovil(req, url.searchParams.get('name') || 'archivo'));

  // ---- chats ocultos (ocultos.ts): contraseña propia → llave temporal para ver su lista ----
  if (p === '/api/ocultos' && m === 'GET') return send(res, 200, { configurada: ocultos.hayContrasena() });
  if (p === '/api/ocultos/crear' && m === 'POST') { const b = await readBody(req); return send(res, 200, { llave: ocultos.crear(b.password) }); }
  if (p === '/api/ocultos/abrir' && m === 'POST') { const b = await readBody(req); return send(res, 200, { llave: await ocultos.abrir(b.password) }); }
  if (p === '/api/ocultos/cerrar' && m === 'POST') { const b = await readBody(req); ocultos.cerrar(typeof b.llave === 'string' ? b.llave : ''); return send(res, 200, { ok: true }); }
  if (p === '/api/ocultos/cambiar' && m === 'POST') { const b = await readBody(req); await ocultos.cambiar(b.actual, b.nueva); return send(res, 200, { ok: true }); }

  if (p === '/api/chats' && m === 'GET') {
    const verOcultos = url.searchParams.get('ocultos') === '1';
    if (verOcultos && !ocultos.llaveOk(url.searchParams.get('llave'))) return send(res, 403, { error: 'Los ocultos se han cerrado: vuelve a poner la contraseña' });
    return send(res, 200, chats.list({
      ocultos: verOcultos,
      q: url.searchParams.get('q') || undefined,
      cursor: url.searchParams.get('cursor') || undefined,
      archived: url.searchParams.get('archived') === '1',
      group: isGroup(url.searchParams.get('group')) ? url.searchParams.get('group') as ChatGroup : undefined,
      limit: Number(url.searchParams.get('limit') || 50),
    }));
  }
  if (p === '/api/search' && m === 'GET') {
    return send(res, 200, searchIndex.search(url.searchParams.get('q') || '', Math.min(Math.max(Number(url.searchParams.get('limit') || 60), 1), 200)));
  }
  if (p === '/api/chats' && m === 'POST') {
    const b = await readBody(req);
    if (typeof b.agent !== 'string' || !b.agent) return send(res, 400, { error: 'Falta agent' });
    return send(res, 200, await chats.create({
      agent: b.agent, model: typeof b.model === 'string' ? b.model : undefined,
      text: typeof b.text === 'string' && b.text.trim() ? b.text : undefined,
      group: isGroup(b.group) ? b.group : undefined,
    }));
  }

  // GET del fichero de un adjunto (imagen o documento) ya subido: chatId + id (con extensión), dos segmentos
  const ma = p.match(/^\/api\/chats\/([A-Za-z0-9._-]+)\/attachments\/([A-Za-z0-9._-]+)$/);
  if (ma && (m === 'GET' || m === 'HEAD')) {
    if (!chats.exists(ma[1])) return send(res, 404, { error: 'Chat no encontrado' });
    return serveAttachment(req, res, ma[1], ma[2], url);
  }

  // dispositivo donde se usó cada conversación: [{sid, device, at}] (también de conversaciones que aún no han llegado)
  if (p === '/api/devices' && m === 'POST') {
    const b = await readBody(req);
    const items: unknown[] = Array.isArray(b.items) ? b.items : [];
    let ok = 0;
    for (const it of items.slice(0, 5000)) {
      const x = it as { sid?: unknown; device?: unknown; at?: unknown };
      if (typeof x.sid !== 'string' || typeof x.device !== 'string') continue;
      const at = typeof x.at === 'number' && Number.isFinite(x.at) ? x.at : Date.now();
      if (chats.markDevice(x.sid, x.device, at)) ok++;
    }
    return send(res, 200, { ok });
  }

  // ---- Notas de voz (transcribir.ts). Al pulsar el micro: que el modelo vaya cargando mientras Pau habla
  if (p === '/api/transcribir/preparar' && m === 'POST') return send(res, 200, prepararVoz());
  // El cuerpo es el audio crudo (streaming a disco); se transcribe con faster-whisper y se devuelve el texto.
  // ?chat=<id> (opcional): el audio se queda guardado en los adjuntos de ese chat; sin chat, se borra al terminar.
  if (p === '/api/transcribir' && m === 'POST') {
    const chatId = url.searchParams.get('chat') || '';
    const guardar = /^[A-Za-z0-9._-]+$/.test(chatId) && !chatId.includes('..') && chats.exists(chatId);
    const mime = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
    const ext = mime.includes('ogg') ? 'ogg' : mime.includes('mp4') || mime.includes('aac') || mime.includes('m4a') ? 'm4a' : mime.includes('wav') ? 'wav' : mime.includes('mpeg') ? 'mp3' : 'webm';
    const name = `nota-de-voz-${new Date().toLocaleString('sv-SE', { timeZone: 'Europe/Madrid' }).replace(/[: ]/g, '-')}.${ext}`;   // hora de España
    const dir = guardar ? attachmentsDir(chatId) : path.join(config.dataDir, 'voz-tmp');
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const attId = idAdjunto(name), final = path.join(dir, attId), tmp = final + '.subiendo';
    const MAX_VOZ = 60 * 1024 * 1024;
    req.setTimeout(0);
    let size = 0;
    try {
      await new Promise<void>((resolve, reject) => {
        const ws = fs.createWriteStream(tmp, { mode: 0o600 });
        req.on('data', (c: Buffer) => { size += c.length; if (size > MAX_VOZ) { req.unpipe(ws); ws.destroy(); reject(Object.assign(new Error('Audio demasiado grande'), { status: 413 })); } });
        req.on('aborted', () => { ws.destroy(); reject(new Error('Subida cancelada')); });
        req.on('error', reject); ws.on('error', reject); ws.on('finish', () => resolve());
        req.pipe(ws);
      });
    } catch (e) { try { fs.unlinkSync(tmp); } catch { /* ya no está */ } throw e; }
    if (size < 200) { try { fs.unlinkSync(tmp); } catch { /* */ } return send(res, 400, { error: 'El audio está vacío' }); }
    fs.renameSync(tmp, final);
    try {
      const t = await transcribir(final, (url.searchParams.get('lang') || 'es').slice(0, 5));
      console.log(`[voz] ${t.duration}s de audio → ${t.secs}s con ${t.model} (${size} B)`);
      const audio = guardar ? { id: attId, name, mime: mime || 'audio/webm', size, url: urlAdjuntoServidor(chatId, attId, name) } : undefined;
      return send(res, 200, { ...t, audio });
    } catch (e) {
      return send(res, 422, { error: (e as Error).message || 'No se pudo transcribir' });   // no 502: nginx lo cambia por su página de «caído»
    } finally {
      if (!guardar) { try { fs.unlinkSync(final); } catch { /* */ } }
    }
  }

  // shells en segundo plano de un chat: salida (últimos KB) y parar
  const ms = p.match(/^\/api\/chats\/([A-Za-z0-9._-]+)\/shells\/([a-z0-9]+)(\/stop)?$/);
  if (ms) {
    if (!chats.exists(ms[1])) return send(res, 404, { error: 'Chat no encontrado' });
    if (!ms[3] && m === 'GET') return send(res, 200, await chats.shellOutput(ms[1], ms[2], Number(url.searchParams.get('bytes')) || undefined));
    if (ms[3] && m === 'POST') { await chats.stopShell(ms[1], ms[2]); return send(res, 202, { ok: true }); }
    return send(res, 405, { error: 'Método no admitido' });
  }

  const mm = p.match(/^\/api\/chats\/([A-Za-z0-9._-]+)(?:\/(messages|interrupt|permission|answer|debug|stop|upload|upload-doc|upload-file|btw|rewind|visto))?$/);
  if (mm) {
    const id = mm[1];
    const sub = mm[2];
    if (sub === 'stop' && m === 'POST') { await chats.close(id); invalidateSystem(); return send(res, 202, { ok: true }); }
    if (!chats.exists(id)) return send(res, 404, { error: 'Chat no encontrado' });
    if (sub === 'upload' && m === 'POST') {
      const b = await readBody(req, MAX_UPLOAD_BODY);
      const mime = typeof b.mime === 'string' ? b.mime : '';
      const ext = extForMime(mime);
      if (!ext) return send(res, 400, { error: 'Formato de imagen no admitido' });
      if (typeof b.dataBase64 !== 'string' || !b.dataBase64) return send(res, 400, { error: 'Falta dataBase64' });
      let data: Buffer;
      try { data = Buffer.from(b.dataBase64, 'base64'); } catch { return send(res, 400, { error: 'Base64 inválido' }); }
      if (data.length > MAX_IMAGE_BYTES) return send(res, 413, { error: 'Imagen demasiado grande (máx. 8 MB)' });
      const attId = `${crypto.randomUUID()}.${ext}`;
      const dir = attachmentsDir(id);
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      fs.writeFileSync(path.join(dir, attId), data, { mode: 0o600 });
      const name = typeof b.name === 'string' && b.name.trim() ? b.name.trim() : `imagen.${ext}`;
      return send(res, 200, { id: attId, name, mime, url: `/api/chats/${id}/attachments/${attId}` });
    }
    if (!sub && m === 'GET') return send(res, 200, chats.getSummary(id));
    if (!sub && m === 'PATCH') {
      const b = await readBody(req);
      if (typeof b.device === 'string' && b.device.trim()) { chats.setDevice(id, b.device); return send(res, 200, chats.getSummary(id)); }
      return send(res, 200, await chats.patch(id, {
        title: typeof b.title === 'string' ? b.title : undefined,
        archived: typeof b.archived === 'boolean' ? b.archived : undefined,
        model: typeof b.model === 'string' ? b.model : undefined,
        group: isGroup(b.group) ? b.group : undefined,
        agent: typeof b.agent === 'string' ? b.agent : undefined,
        pinned: typeof b.pinned === 'boolean' ? b.pinned : undefined,
        hidden: typeof b.hidden === 'boolean' ? b.hidden : undefined,
      }));
    }
    if (!sub && m === 'DELETE') { await chats.remove(id); return send(res, 204); }
    if (sub === 'messages' && m === 'GET') {
      return send(res, 200, await chats.messages(id, url.searchParams.get('before') || undefined, Number(url.searchParams.get('limit') || 50)));
    }
    if (sub === 'messages' && m === 'POST') {
      const b = await readBody(req);
      const attachments = Array.isArray(b.attachments)
        ? b.attachments.filter((a: unknown): a is { id: string; name: string; mime: string } =>
            !!a && typeof a === 'object' && typeof (a as any).id === 'string' && typeof (a as any).mime === 'string')
          .map((a: any) => ({ id: a.id, name: typeof a.name === 'string' ? a.name : '', mime: a.mime }))
        : undefined;
      // ---- Adjuntar documentos: documents? = [{id,name,mime,size}] subidos antes por POST .../upload-doc ----
      const documents = Array.isArray(b.documents)
        ? b.documents.filter((d: any) => d && typeof d.id === 'string' && typeof d.name === 'string' && typeof d.mime === 'string' && typeof d.size === 'number')
        : undefined;
      const files = Array.isArray(b.files)
        ? b.files.filter((f: any) => f && typeof f.id === 'string' && /^[A-Za-z0-9._-]+$/.test(f.id) && !f.id.includes('..') && typeof f.name === 'string')
          .map((f: any) => ({ id: f.id as string, name: nombreRelativo(f.name), mime: typeof f.mime === 'string' ? f.mime : '', size: Number(f.size) || 0 }))
        : undefined;
      if (typeof b.text !== 'string' || (!b.text.trim() && !attachments?.length && !documents?.length && !files?.length)) return send(res, 400, { error: 'Falta text' });
      chats.send(id, b.text, attachments, documents, files, equipoDePeticion(req)).catch((e) => chats.fail(id, e));
      return send(res, 202, { ok: true });
    }
    // ---- Adjuntar documentos: subir PDF (base64) o texto plano (texto ya decodificado) antes de enviar el mensaje ----
    // ---- Subida en STREAMING de cualquier fichero, sin límite de tamaño ni de tipo (a disco directo, sin base64 ni memoria) ----
    if (sub === 'upload-file' && m === 'POST') {
      const name = nombreRelativo(url.searchParams.get('name') || 'archivo');   // puede traer la ruta dentro de una carpeta soltada
      const mime = (String(req.headers['x-file-mime'] || '').split(';')[0].trim()) || mimeDe(name);
      const len = Number(req.headers['content-length'] || 0);
      const dir = attachmentsDir(id);
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      try { const sf = fs.statfsSync(dir); if (len && Number(sf.bavail) * Number(sf.bsize) < len + 2 * 1024 ** 3) return send(res, 507, { error: 'No hay espacio libre suficiente en el servidor' }); } catch { /* sin dato de espacio: se intenta */ }
      const attId = idAdjunto(name), final = path.join(dir, attId), tmp = final + '.subiendo';
      req.setTimeout(0);
      let size = 0;
      try {
        await new Promise<void>((resolve, reject) => {
          const ws = fs.createWriteStream(tmp, { mode: 0o600 });
          req.on('data', (c: Buffer) => { size += c.length; });
          req.on('aborted', () => { ws.destroy(); reject(new Error('Subida cancelada')); });
          req.on('error', reject); ws.on('error', reject); ws.on('finish', () => resolve());
          req.pipe(ws);
        });
      } catch (e) { try { fs.unlinkSync(tmp); } catch { /* ya no está */ } throw e; }
      fs.renameSync(tmp, final);
      return send(res, 200, { id: attId, name, mime, size, url: urlAdjuntoServidor(id, attId, name) });
    }
    if (sub === 'upload-doc' && m === 'POST') {
      const b = await readBody(req, 24 * 1024 * 1024);
      const mime = typeof b.mime === 'string' ? b.mime : '';
      const name = typeof b.name === 'string' && b.name.trim() ? b.name.trim().slice(0, 200) : 'documento';
      if (!(mime in DOC_MIME_LIMITS)) return send(res, 400, { error: 'Tipo de documento no admitido' });
      let buf: Buffer;
      if (typeof b.dataBase64 === 'string') buf = Buffer.from(b.dataBase64, 'base64');
      else if (typeof b.text === 'string') buf = Buffer.from(b.text, 'utf8');
      else return send(res, 400, { error: 'Falta el contenido del documento' });
      if (buf.length > DOC_MIME_LIMITS[mime]) return send(res, 413, { error: 'Documento demasiado grande' });
      const attId = `${crypto.randomUUID()}.${DOC_EXT[mime]}`;
      const dir = attachmentsDir(id);
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      fs.writeFileSync(path.join(dir, attId), buf);
      return send(res, 200, { id: attId, name, mime, size: buf.length, url: `/api/chats/${id}/attachments/${attId}` });
    }
    if (sub === 'interrupt' && m === 'POST') { await chats.interrupt(id); return send(res, 202, { ok: true }); }
    // Pau ha abierto el chat y lo ve: se quita la alerta de parada de la lista
    if (sub === 'visto' && m === 'POST') { chats.visto(id); return send(res, 204); }
    if (sub === 'btw' && m === 'POST') {
      const b = await readBody(req);
      if (typeof b.question !== 'string' || !b.question.trim()) return send(res, 400, { error: 'Falta la pregunta' });
      return send(res, 200, await chats.btw(id, b.question.trim()));
    }
    if (sub === 'rewind' && m === 'POST') {
      const b = await readBody(req);
      if (typeof b.messageId !== 'string') return send(res, 400, { error: 'Falta messageId' });
      return send(res, 200, await chats.rewind(id, b.messageId));
    }
    if (sub === 'permission' && m === 'POST') {
      const b = await readBody(req);
      if (!['allow', 'allow_always', 'deny'].includes(b.decision) || typeof b.requestId !== 'string') return send(res, 400, { error: 'Petición inválida' });
      await chats.permission(id, b.requestId, b.decision);
      return send(res, 202, { ok: true });
    }
    if (sub === 'answer' && m === 'POST') {
      const b = await readBody(req);
      if (typeof b.requestId !== 'string' || !b.answers || typeof b.answers !== 'object') return send(res, 400, { error: 'Petición inválida' });
      const answers: Record<string, string> = {};
      for (const [k, v] of Object.entries(b.answers)) answers[k] = Array.isArray(v) ? v.join(', ') : String(v);
      await chats.answer(id, b.requestId, answers);
      return send(res, 202, { ok: true });
    }
    if (sub === 'debug' && m === 'GET') return send(res, 200, chats.debug(id));
  }
  return send(res, 404, { error: 'No existe' });
}

function serveStatic(req: http.IncomingMessage, res: http.ServerResponse, url: URL) {
  const root = config.webDir;
  let rel: string; try { rel = decodeURIComponent(url.pathname); } catch { return send(res, 400, { error: 'URL inválida' }); }
  if (rel.includes('\0')) return send(res, 400);
  let file = path.normalize(path.join(root, rel));
  if (file !== root && !file.startsWith(root + path.sep)) return send(res, 403);
  let st: fs.Stats | undefined;
  try { st = fs.statSync(file); if (st.isDirectory()) { file = path.join(file, 'index.html'); st = fs.statSync(file); } } catch { st = undefined; }
  if (!st) {
    // SPA: rutas desconocidas sin extensión -> index.html
    if (path.extname(rel)) return send(res, 404, { error: 'No existe' });
    file = path.join(root, 'index.html');
    try { st = fs.statSync(file); } catch {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end('<!doctype html><meta charset="utf-8"><title>Jarvis</title><p style="font-family:sans-serif">Jarvis Chats: el backend funciona; la web aún no está desplegada.</p>');
      return;
    }
  }
  const ext = path.extname(file).toLowerCase();
  const immutable = /\/assets\//.test(file) && /[.-][A-Za-z0-9_-]{8,}\.\w+$/.test(file);
  res.writeHead(200, {
    'Content-Type': MIME[ext] || 'application/octet-stream',
    'Content-Length': st.size,
    'Cache-Control': ext === '.html' || file.endsWith('jc-web.json') ? 'no-cache' : immutable ? 'public, max-age=31536000, immutable' : 'public, max-age=300',
  });
  if (req.method === 'HEAD') return res.end();
  fs.createReadStream(file).pipe(res);
}

export function startHttp() {
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', 'http://x');
    try {
      if (url.pathname.startsWith('/api/')) {
        cors(req, res);
        if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }
        await api(req, res, url);
      } else if (req.method === 'GET' || req.method === 'HEAD') {
        serveStatic(req, res, url);
      } else send(res, 405);
    } catch (e: any) {
      const status = e?.status || 500;
      if (status >= 500) console.error('[http]', req.method, url.pathname, e);
      if (!res.headersSent) send(res, status, { error: e?.message || 'Error' });
      else res.end();
    }
  });

  const wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });
  server.on('upgrade', (req, socket, head) => {
    const url = new URL(req.url || '/', 'http://x');
    if (url.pathname === '/api/movil/ws') { const t = url.searchParams.get('token'); movilUpgrade(req, socket, head, tokenOk(t), () => tokenOk(t)); return; }
    if (url.pathname !== '/api/stream') { socket.write('HTTP/1.1 404 Not Found\r\n\r\n'); socket.destroy(); return; }
    if (!tokenOk(url.searchParams.get('token'))) {
      // aceptar y cerrar con 4401 para que el cliente sepa que debe volver a entrar
      wss.handleUpgrade(req, socket, head, (ws) => ws.close(4401, 'No autorizado'));
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => onWs(ws, Number(url.searchParams.get('since') || 0), req, url.searchParams.get('token')));
  });

  server.on('error', (e) => { console.error('[http] el servidor no pudo escuchar:', e); process.exit(1); });   // que systemd lo reinicie, en vez de quedarse «activo» sin servir
  server.requestTimeout = 0;      // las subidas de ficheros grandes por el móvil pueden tardar horas: sin tope de tiempo
  server.headersTimeout = 60_000;
  server.listen(config.port, config.host, () => console.log(`[http] escuchando en ${config.host}:${config.port} (web: ${config.webDir})`));
  return server;
}

function onWs(ws: WebSocket, since: number, req: http.IncomingMessage, token: string | null) {
  // los ordenadores dicen si Pau los está usando (para no avisar al móvil); el móvil no cuenta
  const escritorio = !esMovilUA(String(req.headers['user-agent'] || '')), equipo = equipoCorto(req);
  let alive = true;
  const out = (ev: unknown) => {
    if (ws.readyState !== ws.OPEN) return;
    if (ws.bufferedAmount > 8 * 1024 * 1024) { ws.terminate(); return; }      // cliente lento o medio muerto: se corta (la app resincroniza al reconectar)
    ws.send(JSON.stringify(ev));
  };
  for (const ev of bus.since(since)) out(ev);
  const off = bus.on(out);
  ws.on('pong', () => { alive = true; });
  const ping = setInterval(() => {
    // si a este dispositivo lo han echado (o su sesión caducó), se le corta ya: 4401 = vuelve a entrar
    if (!tokenOk(token)) { ws.close(4401, 'Sesión cerrada'); return; }
    if (!alive) { ws.terminate(); return; }
    alive = false;
    try { ws.ping(); } catch {}
  }, 30_000);
  ws.on('message', (d) => {
    // el cliente puede mandar {"type":"ping"}; respondemos con el seq actual
    try {
      const j = JSON.parse(String(d));
      if (j?.type === 'ping') out({ type: 'pong', seq: bus.current() });
      else if (j?.type === 'actividad' && escritorio) actividad(ws, equipo, j.activo === true);
    } catch {}
  });
  ws.on('close', () => { off(); clearInterval(ping); olvidar(ws); });
  ws.on('error', () => {});
}
