// Sesiones de inicio de sesión por dispositivo: cada login crea una sesión con su PROPIO token
// (aleatorio), para ver desde la app qué dispositivos tienen la sesión abierta y poder cerrársela
// a uno concreto («echarlo») sin tocar a los demás.
//
// - El token NO se guarda en claro: solo su sha256 (quien lea sesiones.json no saca un token válido).
// - Caducidad: las sesiones caducan a los `caducaMs` de iniciarse (Pau la elige en Ajustes → Dispositivos;
//   0 = nunca). Al caducar, ese dispositivo tiene que volver a meter la contraseña.
// - El token maestro (JC_TOKENS) sigue valiendo aparte (lo comprueba http.ts): es para los scripts
//   (comando `movil`, conv-sync de los PC). Los navegadores que aún lo tenían lo canjean solos por una
//   sesión propia (`canjear`), así salen en la lista y caducan como las demás.
import crypto from 'node:crypto';
import path from 'node:path';
import { config } from './config.ts';
import { readJson, writeJsonAtomic, debounce, clip } from './util.ts';

export interface Sesion {
  id: string;
  /** sha256 hex del token */
  h: string;
  nombre: string;
  ip: string;
  ua: string;
  creada: number;
  vista: number;
  /** caducidad propia de esta sesión (ms); si no está, usa la global de ajustes */
  caducaMs?: number;
}

/** Lo que ve la app (sin el hash). `actual` = la sesión de este mismo dispositivo; `caduca` = cuándo (0 = nunca).
 *  `caducaMs` = duración efectiva de ESTA sesión (propia si la tiene, si no la global); `propia` = tiene duración propia. */
export interface SesionVista {
  id: string; nombre: string; ip: string; ua: string; creada: number; vista: number; caduca: number; caducaMs: number; propia: boolean; actual: boolean;
}

export interface AjustesSesiones { caducaMs: number }

/** Opciones que ofrece la app (ms). 0 = nunca. */
export const OPCIONES_CADUCIDAD = [3_600_000, 12 * 3_600_000, 86_400_000, 3 * 86_400_000, 7 * 86_400_000, 30 * 86_400_000, 90 * 86_400_000, 0];
const POR_DEFECTO = 30 * 86_400_000;

const FILE = () => path.join(config.dataDir, 'sesiones.json');
const FILE_AJ = () => path.join(config.dataDir, 'sesiones-ajustes.json');
const sha = (t: string) => crypto.createHash('sha256').update(t).digest('hex');

let lista: Sesion[] = readJson<Sesion[]>(FILE(), []).filter((s) => s && typeof s.h === 'string' && typeof s.id === 'string');
const porHash = new Map<string, Sesion>(lista.map((s) => [s.h, s]));
let ajustes: AjustesSesiones = { caducaMs: POR_DEFECTO, ...readJson<Partial<AjustesSesiones>>(FILE_AJ(), {}) };

const guardar = debounce(() => writeJsonAtomic(FILE(), lista), 500);

/** Duración efectiva de una sesión: la suya propia si la tiene, si no la global. */
const duracionDe = (s: Sesion) => (s.caducaMs !== undefined ? s.caducaMs : ajustes.caducaMs);
const caducada = (s: Sesion, ahora = Date.now()) => { const d = duracionDe(s); return d > 0 && ahora - s.creada > d; };

function quitar(s: Sesion) {
  porHash.delete(s.h);
  const i = lista.indexOf(s);
  if (i >= 0) lista.splice(i, 1);
}

/** Borra las caducadas. Devuelve cuántas. */
export function purgar(): number {
  const ahora = Date.now();
  const fuera = lista.filter((s) => caducada(s, ahora));
  for (const s of fuera) quitar(s);
  if (fuera.length) guardar();
  return fuera.length;
}
setInterval(purgar, 5 * 60_000).unref();
purgar();

/** Crea una sesión nueva y devuelve su token (solo se ve aquí; luego solo queda su hash). */
export function crear(nombre: string, ip: string, ua: string): string {
  const token = crypto.randomBytes(32).toString('hex');
  const ahora = Date.now();
  const s: Sesion = {
    id: 'ses_' + crypto.randomBytes(8).toString('hex'),
    h: sha(token),
    nombre: clip((nombre || 'Dispositivo').trim(), 60),
    ip: clip((ip || '?').trim(), 60),
    ua: clip((ua || '').trim(), 300),
    creada: ahora,
    vista: ahora,
  };
  lista.push(s);
  porHash.set(s.h, s);
  guardar();
  return token;
}

/** La sesión de ese token, o null (no existe, la echaron o ha caducado). */
export function validar(token: string | null | undefined): Sesion | null {
  if (!token) return null;
  const s = porHash.get(sha(token));
  if (!s) return null;
  if (caducada(s)) { quitar(s); guardar(); return null; }
  return s;
}

/** Marca actividad (última vez; refresca nombre/IP). Se guarda como mucho una vez por minuto. */
export function tocar(s: Sesion, nombre: string, ip: string): void {
  const ahora = Date.now();
  let cambio = ahora - s.vista > 60_000;
  s.vista = ahora;
  if (nombre && nombre !== s.nombre) { s.nombre = clip(nombre.trim(), 60); cambio = true; }
  if (ip && ip !== s.ip) { s.ip = clip(ip.trim(), 60); cambio = true; }
  if (cambio) guardar();
}

/** Echa a un dispositivo. */
export function revocar(id: string): boolean {
  const s = lista.find((x) => x.id === id);
  if (!s) return false;
  quitar(s);
  guardar();
  return true;
}

/** Echa a todos menos al dispositivo de `tokenActual`. Devuelve cuántos. */
export function revocarOtras(tokenActual: string | null | undefined): number {
  const h = tokenActual ? sha(tokenActual) : '';
  const fuera = lista.filter((s) => s.h !== h);
  for (const s of fuera) quitar(s);
  if (fuera.length) guardar();
  return fuera.length;
}

export function verLista(tokenActual: string | null | undefined): SesionVista[] {
  purgar();
  const hActual = tokenActual ? sha(tokenActual) : '';
  return [...lista]
    .sort((a, b) => Number(b.h === hActual) - Number(a.h === hActual) || b.vista - a.vista)
    .map((s) => {
      const d = duracionDe(s);
      return {
        id: s.id, nombre: s.nombre, ip: s.ip, ua: s.ua, creada: s.creada, vista: s.vista,
        caduca: d > 0 ? s.creada + d : 0,
        caducaMs: d,
        propia: s.caducaMs !== undefined,
        actual: s.h === hActual,
      };
    });
}

/** Cambia la caducidad de UNA sesión concreta (duración propia). Si se queda caducada, se cierra. */
export function setCaducidadSesion(id: string, caducaMs: unknown): { ok: boolean; cerradas: number } {
  const s = lista.find((x) => x.id === id);
  if (!s) return { ok: false, cerradas: 0 };
  const v = Number(caducaMs);
  if (!Number.isFinite(v) || v < 0) throw Object.assign(new Error('Caducidad no válida'), { status: 400 });
  s.caducaMs = v === 0 ? 0 : Math.max(10 * 60_000, Math.round(v));
  guardar();
  return { ok: true, cerradas: purgar() };
}

export function verAjustes(): AjustesSesiones & { opciones: number[] } {
  return { ...ajustes, opciones: OPCIONES_CADUCIDAD };
}

/** Cambia la caducidad; se aplica ya (las que pasen del nuevo límite se cierran). */
export function guardarAjustes(p: { caducaMs?: unknown }): AjustesSesiones & { opciones: number[]; cerradas: number } {
  const v = Number(p.caducaMs);
  if (!Number.isFinite(v) || v < 0) throw Object.assign(new Error('Caducidad no válida'), { status: 400 });
  // mínimo 10 min (que no se pueda dejar la app inservible)
  ajustes = { caducaMs: v === 0 ? 0 : Math.max(10 * 60_000, Math.round(v)) };
  writeJsonAtomic(FILE_AJ(), ajustes);
  return { ...verAjustes(), cerradas: purgar() };
}
