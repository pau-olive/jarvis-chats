// Salida a internet de los Claude que lanza la app (13/11/2026).
//
// Problema: Cloudflare, delante de la API de Anthropic, bloquea a ratos la IP de casa (403 «Attention Required»)
// y todos los chats fallan a la vez, porque todas las cuentas salen por la misma conexión.
//
// Solución: un proxy HTTP CONNECT local (127.0.0.1:JC_SALIDA_PORT) dentro de este mismo proceso. Los Claude se lanzan
// con HTTPS_PROXY apuntando aquí y:
//  · normalmente TODO sale directo por la conexión de casa (modo «bloqueo», el de por defecto: Decodo solo cuando hace falta);
//  · cuando un chat recibe el bloqueo, el adaptador llama a `bloqueoCloudflare()`: durante VENTANA_MS el tráfico a
//    Anthropic/Claude sale por los proxies ISP de Decodo, así el reintento ya sale por otra IP;
//    si estando en Decodo vuelve a bloquear, se pasa al siguiente proxy (rota) y se alarga la ventana;
//  · pasada la ventana sin bloqueos, se vuelve a salir directo (las conexiones nuevas; las abiertas siguen hasta cerrarse);
//  · con modo «siempre», lo de Anthropic va siempre por Decodo;
//  · si un proxy de Decodo no conecta, se prueba el siguiente y, si fallan todos, se sale directo (nunca se corta);
//  · el resto del tráfico (npm, GitHub, webs que lea Claude, la red local…) sale directo, sin gastar Decodo.
//
// Config fuera del repo: ~/.jarvis-chats/salida.json
//   { "modo": "bloqueo" | "siempre" | "directo",
//     "usuario": "...", "clave": "...",
//     "proxies": ["proxy.example.com:10001", "proxy.example.com:10002"] }
// Sin ese fichero (o con modo "directo") todo sale directo, como antes.
import http from 'node:http';
import net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.ts';

const PORT = Number(process.env.JC_SALIDA_PORT || 3331);
const FICHERO = path.join(config.dataDir, 'salida.json');
/** hosts que van por Decodo (Anthropic y Claude); todo lo demás sale directo */
const POR_PROXY = /(^|\.)(anthropic\.com|claude\.ai|claude\.com)$/i;
/** tras un bloqueo, ese proxy queda castigado un rato y no se vuelve a elegir mientras haya otro */
const CASTIGO_MS = 15 * 60_000;
/** cuánto dura la salida por Decodo tras un bloqueo (se alarga con cada bloqueo nuevo) */
const VENTANA_MS = Number(process.env.JC_SALIDA_VENTANA_MIN || 30) * 60_000;

interface Cfg { modo: 'bloqueo' | 'siempre'; usuario: string; clave: string; proxies: string[] }

let cfg: Cfg | null = null;
let cfgMtime = -1;
let actual = 0;                        // índice del proxy en uso
const castigado = new Map<number, number>(); // índice → hasta cuándo
let arrancado = false;
/** túneles abiertos hacia Anthropic: al cambiar de salida se cierran, para que el reintento no reutilice la IP bloqueada */
const tuneles = new Map<net.Socket, string>();   // socket del cliente → «directo» o el proxy de Decodo
function cerrarTuneles(via: (v: string) => boolean): number {
  let n = 0;
  for (const [cli, v] of tuneles) if (via(v)) { cli.destroy(); tuneles.delete(cli); n++; }
  return n;
}
let decodoHasta = 0;                   // modo «bloqueo»: hasta cuándo se sale por Decodo
const stats = { decodo: 0, directo: 0, fallosProxy: 0, rotaciones: 0, bytesDecodo: 0 };

function leerCfg(): Cfg | null {
  try {
    const m = fs.statSync(FICHERO).mtimeMs;
    if (m === cfgMtime) return cfg;
    cfgMtime = m;
    const j = JSON.parse(fs.readFileSync(FICHERO, 'utf8'));
    const proxies = Array.isArray(j.proxies) ? j.proxies.map(String).filter(Boolean) : [];
    const modo = j.modo === 'siempre' ? 'siempre' : j.modo === 'directo' ? null : 'bloqueo'; // «decodo» antiguo = bloqueo
    cfg = modo && j.usuario && j.clave && proxies.length
      ? { modo, usuario: String(j.usuario), clave: String(j.clave), proxies } : null;
    if (actual >= proxies.length) actual = 0;
    console.log(`[salida] config: ${cfg ? `Decodo ${cfg.modo === 'siempre' ? 'siempre' : 'solo tras un bloqueo'} (${proxies.length} proxies)` : 'directo'}`);
  } catch { if (cfgMtime !== 0) { cfgMtime = 0; cfg = null; } }
  return cfg;
}

/** ¿la app debe lanzar los Claude a través del proxy local? */
export function salidaActiva(): boolean { return arrancado && !!leerCfg(); }

/** variables de entorno para un proceso de Claude (vacío si se sale directo) */
export function envSalida(): Record<string, string> {
  if (!salidaActiva()) return {};
  const url = `http://127.0.0.1:${PORT}`;
  // NO_PROXY: lo local nunca pasa por aquí (los comandos que lance Claude heredan estas variables)
  const no = 'localhost,127.0.0.1,::1,.local,.lan,192.168.0.0/16,10.0.0.0/8,172.16.0.0/12';
  return { HTTPS_PROXY: url, https_proxy: url, NO_PROXY: no, no_proxy: no };
}

function siguiente(desde: number, n: number): number {
  const ahora = Date.now();
  for (let k = 1; k <= n; k++) {
    const i = (desde + k) % n;
    if ((castigado.get(i) ?? 0) <= ahora) return i;
  }
  return (desde + 1) % n; // todos castigados: rota igualmente
}

/** Un chat ha recibido el 403 de Cloudflare: castiga el proxy actual y pasa al siguiente (con varios a la vez, rota una sola vez). */
let ultimaRotacion = 0;
export function bloqueoCloudflare(chatId: string): void {
  const c = leerCfg();
  if (!c) return;
  if (Date.now() - ultimaRotacion < 20_000) return; // varios chats avisan del mismo bloqueo
  ultimaRotacion = Date.now();
  const yaEnDecodo = c.modo === 'siempre' || Date.now() < decodoHasta;
  decodoHasta = Date.now() + VENTANA_MS;
  if (!yaEnDecodo) {   // bloqueaban la IP de casa: se pasa a Decodo con el proxy actual
    const n = cerrarTuneles((v) => v === 'directo');
    console.log(`[salida] bloqueo de Cloudflare (chat ${chatId}): paso a Decodo (${c.proxies[actual]}) durante ${VENTANA_MS / 60_000} min; cierro ${n} conexiones directas`);
    return;
  }
  castigado.set(actual, Date.now() + CASTIGO_MS);
  const antes = actual;
  actual = siguiente(actual, c.proxies.length);
  stats.rotaciones++;
  const bloqueado = c.proxies[antes];
  cerrarTuneles((v) => v === bloqueado || v === 'directo');
  console.log(`[salida] bloqueo de Cloudflare (chat ${chatId}): ${c.proxies[antes]} → ${c.proxies[actual]}`);
}

export function estadoSalida() {
  const c = leerCfg();
  return { modo: c?.modo ?? 'directo', porDecodo: usarDecodo(), proxy: c?.proxies[actual], ...stats };
}

/** ¿las conexiones nuevas a Anthropic van ahora por Decodo? */
function usarDecodo(): boolean {
  const c = leerCfg();
  if (!c) return false;
  if (c.modo === 'siempre') return true;
  if (decodoHasta && Date.now() >= decodoHasta) { decodoHasta = 0; console.log('[salida] sin bloqueos en la ventana: vuelvo a salir directo'); }
  return decodoHasta > 0;
}

function conectarDirecto(host: string, port: number, cli: net.Socket, head: Buffer) {
  stats.directo++;
  if (POR_PROXY.test(host)) { tuneles.set(cli, 'directo'); cli.on('close', () => tuneles.delete(cli)); }
  const up = net.connect(port, host, () => {
    cli.write('HTTP/1.1 200 Connection Established\r\n\r\n');
    if (head.length) up.write(head);
    up.pipe(cli); cli.pipe(up);
  });
  up.on('error', () => { if (!cli.destroyed) { try { cli.end('HTTP/1.1 502 Bad Gateway\r\n\r\n'); } catch { /* */ } } });
  cli.on('error', () => up.destroy());
  cli.on('close', () => up.destroy());
}

/** túnel por un proxy de Decodo; si no conecta, prueba el siguiente; si fallan todos, sale directo */
function conectarDecodo(c: Cfg, host: string, port: number, cli: net.Socket, head: Buffer, intento = 0) {
  if (intento >= c.proxies.length) { conectarDirecto(host, port, cli, head); return; }
  const idx = actual;
  const [ph, pp] = c.proxies[idx].split(':');
  const req = http.request({
    host: ph, port: Number(pp || 80), method: 'CONNECT', path: `${host}:${port}`, timeout: 6_000,
    headers: { Host: `${host}:${port}`, 'Proxy-Authorization': 'Basic ' + Buffer.from(`${c.usuario}:${c.clave}`).toString('base64') },
  });
  let hecho = false;
  const fallo = (why: string) => {
    if (hecho) return; hecho = true;
    stats.fallosProxy++;
    console.warn(`[salida] ${c.proxies[idx]} no conecta (${why}); pruebo el siguiente`);
    castigado.set(idx, Date.now() + 60_000);
    if (actual === idx) actual = siguiente(idx, c.proxies.length);
    if (!cli.destroyed) conectarDecodo(c, host, port, cli, head, intento + 1);
  };
  req.on('connect', (res, up, upHead) => {
    if (res.statusCode !== 200) { up.destroy(); fallo(`HTTP ${res.statusCode}`); return; }
    hecho = true; stats.decodo++;
    tuneles.set(cli, c.proxies[idx]); cli.on('close', () => tuneles.delete(cli));
    cli.write('HTTP/1.1 200 Connection Established\r\n\r\n');
    if (upHead.length) cli.write(upHead);
    if (head.length) up.write(head);
    up.on('data', (d: Buffer) => { stats.bytesDecodo += d.length; });
    cli.on('data', (d: Buffer) => { stats.bytesDecodo += d.length; });
    up.pipe(cli); cli.pipe(up);
    up.on('error', () => cli.destroy());
    cli.on('error', () => up.destroy());
    cli.on('close', () => up.destroy());
    up.on('close', () => cli.destroy());
  });
  req.on('timeout', () => { req.destroy(); fallo('tiempo agotado'); });
  req.on('error', (e) => fallo(e.message));
  req.end();
}

export function startSalida(): void {
  const srv = http.createServer((_req, res) => { res.writeHead(405); res.end('solo CONNECT\n'); });
  srv.on('connect', (req, cli: net.Socket, head: Buffer) => {
    const m = String(req.url || '').match(/^\[?([^\]]+?)\]?:(\d+)$/);
    if (!m) { cli.end('HTTP/1.1 400 Bad Request\r\n\r\n'); return; }
    const host = m[1], port = Number(m[2]);
    const c = leerCfg();
    if (c && POR_PROXY.test(host) && usarDecodo()) conectarDecodo(c, host, port, cli, head);
    else conectarDirecto(host, port, cli, head);
  });
  srv.on('error', (e) => { arrancado = false; console.error('[salida] no se pudo abrir el proxy local; los Claude saldrán directos:', (e as Error).message); });
  srv.listen(PORT, '127.0.0.1', () => { arrancado = true; leerCfg(); console.log(`[salida] proxy local en 127.0.0.1:${PORT}`); });
  // resumen cada hora en el log (cuánto se gasta de Decodo)
  setInterval(() => {
    if (!cfg) return;
    console.log(`[salida] última hora: ${stats.decodo} túneles por Decodo (${(stats.bytesDecodo / 1048576).toFixed(1)} MB), ${stats.directo} directos, ${stats.fallosProxy} fallos de proxy, ${stats.rotaciones} rotaciones`);
    stats.decodo = stats.directo = stats.fallosProxy = stats.rotaciones = stats.bytesDecodo = 0;
  }, 3600_000).unref();
}
