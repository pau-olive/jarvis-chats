// Desde qué dispositivo escribe Pau cada mensaje («[Le hablo desde: …]», como en el Jarvis de antes).
// Se deduce de la petición HTTP del envío:
//   - app de Windows (Electron, desktop-app/main.js): su User-Agent lleva «JarvisEquipo/<nombre del equipo>»
//   - app Android (WebView de la APK): «Android … wv»
//   - cualquier otro navegador: sistema operativo del User-Agent
// La etiqueta va delante del texto que recibe la IA (no en el mensaje que ve Pau) y la instrucción de abajo le dice
// con qué comando actuar en cada equipo. Al leer el historial se quita (quitarEtiquetaEquipo).
import type { IncomingMessage } from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

interface Equipo { nombre: string; mando: string }

/** Integración opcional: nombre de Windows (hostname) → equipo y comando para manejarlo desde el servidor.
 *  Se lee de `JC_EQUIPOS_FILE` (por defecto `~/.config/jarvis-chats/equipos.json`), p. ej.:
 *  { "MI-PC": { "nombre": "PC de sobremesa", "mando": "~/bin/pc-ctl.sh" } }
 *  Sin fichero no hay equipos: la app funciona igual, solo que la IA no sabe controlar ningún PC. */
function cargarEquipos(): Record<string, Equipo> {
  const f = process.env.JC_EQUIPOS_FILE || path.join(os.homedir(), '.config', 'jarvis-chats', 'equipos.json');
  try {
    const j = JSON.parse(fs.readFileSync(f, 'utf8')) as Record<string, Equipo>;
    return Object.fromEntries(Object.entries(j).map(([k, v]) => [k.toUpperCase(), v]));
  } catch { return {}; }
}
export const EQUIPOS: Record<string, Equipo> = cargarEquipos();

function so(ua: string): string {
  if (/Android/i.test(ua)) return 'Android';
  if (/iPhone|iPad/i.test(ua)) return 'iOS';
  if (/Windows/i.test(ua)) return 'Windows';
  if (/Mac OS X|Macintosh/i.test(ua)) return 'Mac';
  if (/Linux/i.test(ua)) return 'Linux';
  return 'desconocido';
}

/** Texto de la etiqueta para esta petición, p. ej. «HP (portátil) · app Jarvis de Windows · mando: …/portatil-ctl.sh». */
export function equipoDePeticion(req: IncomingMessage): string {
  const ua = String(req.headers['user-agent'] || '');
  const host = ua.match(/JarvisEquipo\/([^\s;)]+)/)?.[1];
  if (host) {
    const e = EQUIPOS[host.toUpperCase()];
    return e ? `${e.nombre} · app Jarvis de Windows · mando: ${e.mando}` : `PC Windows «${host}» · app Jarvis de Windows`;
  }
  if (/Electron\//.test(ua)) return 'un PC Windows (app Jarvis de Windows sin actualizar: no dice cuál; mira cuál está encendido)';
  if (/Android/i.test(ua) && /\bwv\b/.test(ua)) return 'su móvil Android (app Jarvis) · mando: movil';
  if (/Android/i.test(ua)) return 'su móvil Android (navegador) · mando: movil';
  return `un navegador en ${so(ua)}`;
}

/** Nombre corto y legible del dispositivo para la lista de sesiones iniciadas (Ajustes). */
export function nombreSesion(req: IncomingMessage): string {
  const ua = String(req.headers['user-agent'] || '');
  const host = ua.match(/JarvisEquipo\/([^\s;)]+)/)?.[1];
  if (host) {
    const e = EQUIPOS[host.toUpperCase()];
    return e ? `${e.nombre} · app Windows` : `PC Windows «${host}»`;
  }
  if (/Electron\//.test(ua)) return 'App de Windows (sin actualizar)';
  if (/Android/i.test(ua) && /\bwv\b/.test(ua)) return 'App Android (móvil)';
  if (/Android/i.test(ua)) return 'Android (navegador)';
  if (/iPhone|iPad|iPod/i.test(ua)) return 'iPhone/iPad (navegador)';
  return `Navegador en ${so(ua)}`;
}

const RE = /^\[Le hablo desde: [^\]\n]*\]\n?/;
export const etiquetaEquipo = (equipo: string) => `[Le hablo desde: ${equipo}]\n`;
export const quitarEtiquetaEquipo = (t: string) => t.replace(RE, '');
/** Para títulos y vistas previas: quita la etiqueta aunque venga en una sola línea o RECORTADA (sin el «]» final:
 *  «[Le hablo desde: un PC Windows (app Jarvis…» → ''). Nunca debe salir en el nombre de un chat. */
export const sinEtiquetaEquipo = (t: string) => t.replace(/^\s*\[Le hablo desde:[^\]\n]*(?:\]\s*|$)/, '').trim();

/** Para el prompt de sistema de las IA. */
export function instruccionEquipo(): string {
  return 'Cada mensaje de Pau empieza con «[Le hablo desde: …]»: es el dispositivo desde el que te escribe ahora (lo pone la app, no él). ' +
    'Si te pide algo «aquí», «en este», «ábreme…», «enséñame…» sin decir dónde, hazlo en ESE dispositivo. ' +
    (Object.keys(EQUIPOS).length
      ? 'Sus equipos y cómo manejarlos desde el servidor (ejecuta el comando sin argumentos o lee su cabecera para ver las órdenes): ' +
        Object.entries(EQUIPOS).map(([h, e]) => `${e.nombre} (${h}) → ${e.mando}`).join('; ') + '; móvil → movil. ' +
        'Con esos comandos: `status` (si está encendido), `app \'<nombre>\'` abre un programa en su pantalla, `show \'<url|ruta>\'`, `screenshot`, `ventanas`, `exec` para PowerShell… '
      : 'Su móvil se maneja con el comando `movil` (si está instalado). ') +
    'Si el equipo está apagado o sin conexión, díselo claro. La etiqueta no la repitas en tus respuestas.';
}
