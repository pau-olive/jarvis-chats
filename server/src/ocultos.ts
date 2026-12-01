// Chats ocultos: no salen en la lista, ni en el buscador, ni con su título en los avisos del móvil.
// Se ven deslizando la lista hacia abajo con fuerza desde arriba (en el ordenador, rueda hacia arriba
// varias veces) y poniendo la contraseña de ocultos (distinta de la de entrar en la app).
// La contraseña se guarda con scrypt en ~/.jarvis-chats/ocultos.json; al acertarla se da una «llave»
// temporal (en memoria) que la web manda para pedir la lista de ocultos.
import crypto from 'node:crypto';
import path from 'node:path';
import { config } from './config.ts';
import { readJson, writeJsonAtomic, sleep } from './util.ts';

const FILE = () => path.join(config.dataDir, 'ocultos.json');
const LLAVE_MS = 60 * 60_000;   // la llave dura 1 h; la web además cierra los ocultos al salir de esa vista

interface Guardado { salt: string; hash: string; at: number }

const llaves = new Map<string, number>();
let fallos = { n: 0, hasta: 0 };

function hashDe(pw: string, salt: string): string {
  return crypto.scryptSync(pw, salt, 32).toString('hex');
}

function leer(): Guardado | null {
  const g = readJson<Guardado | null>(FILE(), null);
  return g && g.salt && g.hash ? g : null;
}

function nuevaLlave(): string {
  const now = Date.now();
  for (const [k, hasta] of llaves) if (hasta < now) llaves.delete(k);
  const k = crypto.randomBytes(24).toString('base64url');
  llaves.set(k, now + LLAVE_MS);
  return k;
}

export function hayContrasena(): boolean { return !!leer(); }

export function llaveOk(k: string | null | undefined): boolean {
  if (!k) return false;
  const hasta = llaves.get(k);
  if (!hasta) return false;
  if (hasta < Date.now()) { llaves.delete(k); return false; }
  return true;
}

export function cerrar(k: string | null | undefined) { if (k) llaves.delete(k); }

const err = (status: number, msg: string) => Object.assign(new Error(msg), { status });

function guardar(pw: string) {
  const salt = crypto.randomBytes(16).toString('hex');
  writeJsonAtomic(FILE(), { salt, hash: hashDe(pw, salt), at: Date.now() } satisfies Guardado);
}

function validar(pw: unknown): string {
  if (typeof pw !== 'string' || pw.length < 4) throw err(400, 'La contraseña debe tener al menos 4 caracteres');
  if (pw.length > 200) throw err(400, 'Contraseña demasiado larga');
  return pw;
}

async function comprobar(pw: unknown): Promise<void> {
  const g = leer();
  if (!g) throw err(409, 'Aún no hay contraseña de ocultos');
  if (Date.now() < fallos.hasta) throw err(429, 'Demasiados intentos: espera unos minutos');
  const ok = typeof pw === 'string' && crypto.timingSafeEqual(Buffer.from(hashDe(pw, g.salt), 'hex'), Buffer.from(g.hash, 'hex'));
  if (!ok) {
    fallos.n++;
    if (fallos.n >= 6) { fallos = { n: 0, hasta: Date.now() + 10 * 60_000 }; }
    await sleep(800);
    throw err(403, 'Contraseña incorrecta');   // 403, no 401: el 401 cierra la sesión de la app
  }
  fallos.n = 0;
}

/** Primera vez: crea la contraseña. Devuelve la llave. */
export function crear(pw: unknown): string {
  if (leer()) throw err(409, 'Ya hay contraseña de ocultos');
  guardar(validar(pw));
  return nuevaLlave();
}

export async function abrir(pw: unknown): Promise<string> {
  await comprobar(pw);
  return nuevaLlave();
}

export async function cambiar(actual: unknown, nueva: unknown): Promise<void> {
  await comprobar(actual);
  guardar(validar(nueva));
  llaves.clear();
}
