import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export function newId(prefix = ''): string {
  return prefix + Date.now().toString(36) + crypto.randomBytes(4).toString('hex');
}

/** Escritura atómica (tmp + rename) de un JSON. */
const ultimaCopia = new Map<string, number>();
export function writeJsonAtomic(file: string, data: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp${process.pid}`;
  const fd = fs.openSync(tmp, 'w', 0o600);
  try {
    fs.writeFileSync(fd, JSON.stringify(data));
    fs.fsyncSync(fd);                                   // a disco de verdad ANTES de renombrar: un corte de luz no deja un fichero vacío
  } catch (e) {
    try { fs.closeSync(fd); } catch { /* ya cerrado */ }
    try { fs.unlinkSync(tmp); } catch { /* sin temporal */ }   // disco lleno: no dejar el temporal a medias ocupando más
    throw e;
  }
  fs.closeSync(fd);
  // una copia .bak del último fichero bueno (como mucho cada 60 s por fichero: state.json se guarda cada pocos segundos)
  const ahora = Date.now();
  if (ahora - (ultimaCopia.get(file) ?? 0) > 60_000) {
    try { JSON.parse(fs.readFileSync(file, 'utf8')); fs.copyFileSync(file, `${file}.bak`); ultimaCopia.set(file, ahora); } catch { /* no existía o ya estaba mal: no se pisa la copia buena */ }
  }
  fs.renameSync(tmp, file);
  try { const d = fs.openSync(path.dirname(file), 'r'); fs.fsyncSync(d); fs.closeSync(d); } catch { /* algunos sistemas no dejan */ }
}

/** Lee un JSON. Solo devuelve `fallback` si el fichero NO EXISTE: si está corrupto se aparta (.corrupt-<ts>) y se prueba la copia .bak;
 *  así un fichero estropeado nunca se convierte en «vacío» y el siguiente guardado lo sobrescribe (se perderían todos los chats). */
export function readJson<T>(file: string, fallback: T): T {
  for (let intento = 0; intento < 2; intento++) {
    try { return JSON.parse(fs.readFileSync(file, 'utf8')) as T; }
    catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (code === 'ENOENT') return fallback;
      if (e instanceof SyntaxError) {
        console.error(`[readJson] ${file} está corrupto: se aparta y se prueba la copia .bak`);
        try { fs.renameSync(file, `${file}.corrupt-${Date.now()}`); } catch { /* */ }
        try { return JSON.parse(fs.readFileSync(`${file}.bak`, 'utf8')) as T; } catch { return fallback; }
      }
      if (intento === 0) { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 250); continue; }   // error de lectura pasajero (EMFILE, EIO…): un reintento
      console.error(`[readJson] no se pudo leer ${file}: ${(e as Error).message}`);
      return fallback;
    }
  }
  return fallback;
}

/** Ejecuta fn como mucho una vez cada `ms` (al final del intervalo). */
export function debounce(fn: () => void, ms: number): () => void {
  let t: NodeJS.Timeout | null = null;
  return () => {
    if (t) return;
    t = setTimeout(() => { t = null; try { fn(); } catch (e) { console.error('[debounce]', e); } }, ms);
  };
}

export function clip(s: string, n: number): string {
  if (s.length <= n) return s;
  return s.slice(0, n - 1).trimEnd() + '…';
}

export function oneLine(s: string): string {
  return s.replace(/\s+/g, ' ').trim();
}

/** Normaliza para búsqueda: minúsculas y sin acentos. */
export function norm(s: string): string {
  return s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
}

/** Lee [start, end) de un fichero como texto. */
export function readRange(file: string, start: number, end: number): string {
  return readBytes(file, start, end).toString('utf8');
}

/** Lee [start, end) de un fichero como Buffer. */
export function readBytes(file: string, start: number, end: number): Buffer {
  const fd = fs.openSync(file, 'r');
  try {
    const len = Math.max(0, end - start);
    const buf = Buffer.alloc(len);
    let off = 0;
    while (off < len) {
      const n = fs.readSync(fd, buf, off, len - off, start + off);
      if (n <= 0) break;
      off += n;
    }
    return buf.subarray(0, off);
  } finally {
    fs.closeSync(fd);
  }
}

export function sleep(ms: number) { return new Promise((r) => setTimeout(r, ms)); }

/** Imágenes admitidas para adjuntar a un mensaje (solo agente Claude, de momento). */
export const IMAGE_MIMES: Record<string, string> = {
  'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif',
};
export function extForMime(mime: string): string | undefined { return IMAGE_MIMES[mime]; }

/** ¿La ruta (cwd o carpeta de proyecto) es de trabajo? Entonces la conversación va a «trabajo» por defecto.
 *  Se configura con JC_GRUPO_TRABAJO (expresión regular, sin distinguir mayúsculas). */
const WORK_RE = new RegExp(process.env.JC_GRUPO_TRABAJO || 'trabajo|work|empresa|cliente', 'i');
export function isWorkPath(p: string | undefined | null): boolean {
  return !!p && WORK_RE.test(p);
}
