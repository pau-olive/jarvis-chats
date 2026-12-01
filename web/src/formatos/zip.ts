/** Lector mínimo de ZIP: lo que hace falta para mirar por dentro un .xlsx, .ods o .docx (todos son zips).
 *  Sin dependencias: descomprime con DecompressionStream('deflate-raw'), que llevan los navegadores
 *  modernos y el WebView de Android. Si no está, `soportado` es false y se enseña la descarga. */
export const soportado = () => typeof DecompressionStream !== 'undefined';

export type Zip = Map<string, Uint8Array>;

const u16 = (d: DataView, o: number) => d.getUint16(o, true);
const u32 = (d: DataView, o: number) => d.getUint32(o, true);

async function inflar(datos: Uint8Array, metodo: number): Promise<Uint8Array> {
  if (metodo === 0) return datos;
  if (metodo !== 8) throw new Error(`Compresión no soportada (${metodo})`);
  const ds = new DecompressionStream('deflate-raw');
  const buf = await new Response(new Blob([datos as BlobPart]).stream().pipeThrough(ds)).arrayBuffer();
  return new Uint8Array(buf);
}

/** Campo extra ZIP64 (0x0001): trae los valores de 64 bits de los que valían 0xffffffff, en este orden. */
function zip64(extra: Uint8Array, faltan: ('sin' | 'comp' | 'off')[]): Partial<Record<'sin' | 'comp' | 'off', number>> {
  const d = new DataView(extra.buffer, extra.byteOffset, extra.byteLength);
  for (let p = 0; p + 4 <= extra.byteLength;) {
    const id = u16(d, p), len = u16(d, p + 2);
    if (id === 0x0001) {
      const out: Partial<Record<'sin' | 'comp' | 'off', number>> = {};
      let q = p + 4;
      for (const k of faltan) { if (q + 8 > p + 4 + len) break; out[k] = Number(d.getBigUint64(q, true)); q += 8; }
      return out;
    }
    p += 4 + len;
  }
  return {};
}

/** Un fichero (o carpeta) del zip, tal como lo cuenta el directorio central. */
export interface Entrada {
  nombre: string; carpeta: boolean; metodo: number; comp: number; sin: number; off: number;
  cifrado: boolean; fecha?: Date;
}

/** Algo de lo que leer trozos del zip: un buffer entero o un archivo remoto por Range. */
export interface Lector { total: number; leer: (ini: number, fin: number) => Promise<Uint8Array> }
export const lectorDeBuffer = (buf: ArrayBuffer): Lector => {
  const b = new Uint8Array(buf);
  return { total: b.byteLength, leer: async (ini, fin) => b.subarray(ini, Math.min(fin, b.byteLength)) };
};

const dosFecha = (t: number, f: number): Date | undefined => {
  if (!f) return undefined;
  return new Date(1980 + (f >> 9), ((f >> 5) & 15) - 1, f & 31, t >> 11, (t >> 5) & 63, (t & 31) * 2);
};

/** Lee el índice del zip (directorio central) sin descomprimir nada. */
export async function indiceZip(l: Lector): Promise<Entrada[]> {
  const colaIni = Math.max(0, l.total - 66_000 - 22);
  const cola = await l.leer(colaIni, l.total);
  const dc = new DataView(cola.buffer, cola.byteOffset, cola.byteLength);
  let eocd = -1;
  for (let i = cola.byteLength - 22; i >= 0; i--) if (u32(dc, i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error('El archivo no es un ZIP válido');
  let n = u16(dc, eocd + 10);
  let cd = u32(dc, eocd + 16);
  let cdLen = u32(dc, eocd + 12);
  if (cd === 0xffffffff || n === 0xffff || cdLen === 0xffffffff) {   // ZIP64
    const loc = eocd - 20;
    if (loc >= 0 && u32(dc, loc) === 0x07064b50) {
      const z = Number(dc.getBigUint64(loc + 8, true));
      const r = await l.leer(z, z + 56);
      const dz = new DataView(r.buffer, r.byteOffset, r.byteLength);
      if (r.byteLength >= 56 && u32(dz, 0) === 0x06064b50) {
        n = Number(dz.getBigUint64(32, true)); cdLen = Number(dz.getBigUint64(40, true)); cd = Number(dz.getBigUint64(48, true));
      }
    }
  }
  if (cd + cdLen > l.total) throw new Error('El ZIP está incompleto o dañado');
  const bytes = cdLen <= cola.byteLength && cd >= colaIni ? cola.subarray(cd - colaIni, cd - colaIni + cdLen) : await l.leer(cd, cd + cdLen);
  const d = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const utf8 = new TextDecoder();
  const out: Entrada[] = [];
  let p = 0;
  for (let i = 0; i < n && p + 46 <= bytes.byteLength; i++) {
    if (u32(d, p) !== 0x02014b50) break;
    const flags = u16(d, p + 8), metodo = u16(d, p + 10);
    const nomLen = u16(d, p + 28), extLen = u16(d, p + 30), comLen = u16(d, p + 32);
    let comp = u32(d, p + 20), sin = u32(d, p + 24), off = u32(d, p + 42);
    const nombre = utf8.decode(bytes.subarray(p + 46, p + 46 + nomLen)).replace(/\\/g, '/');
    const faltan: ('sin' | 'comp' | 'off')[] = [];
    if (sin === 0xffffffff) faltan.push('sin');
    if (comp === 0xffffffff) faltan.push('comp');
    if (off === 0xffffffff) faltan.push('off');
    if (faltan.length) {
      const z = zip64(bytes.subarray(p + 46 + nomLen, p + 46 + nomLen + extLen), faltan);
      if (z.sin != null) sin = z.sin;
      if (z.comp != null) comp = z.comp;
      if (z.off != null) off = z.off;
    }
    out.push({ nombre, carpeta: nombre.endsWith('/'), metodo, comp, sin, off, cifrado: (flags & 1) === 1, fecha: dosFecha(u16(d, p + 12), u16(d, p + 14)) });
    p += 46 + nomLen + extLen + comLen;
  }
  return out;
}

/** Saca (y descomprime) un fichero concreto del zip. */
export async function extraer(l: Lector, e: Entrada): Promise<Uint8Array> {
  if (e.cifrado) throw new Error('Está protegido con contraseña');
  const cab = await l.leer(e.off, e.off + 30);
  const dh = new DataView(cab.buffer, cab.byteOffset, cab.byteLength);
  if (cab.byteLength < 30 || u32(dh, 0) !== 0x04034b50) throw new Error('El ZIP está dañado');
  const ini = e.off + 30 + u16(dh, 26) + u16(dh, 28);
  if (ini + e.comp > l.total) throw new Error('El ZIP está incompleto');
  return inflar(await l.leer(ini, ini + e.comp), e.metodo);
}

/** Devuelve el contenido de cada fichero del zip (solo los que se piden, si se filtra). */
export async function leerZip(buf: ArrayBuffer, quiero?: (nombre: string) => boolean): Promise<Zip> {
  const l = lectorDeBuffer(buf);
  const out: Zip = new Map();
  for (const e of await indiceZip(l)) {
    if (e.carpeta || (quiero && !quiero(e.nombre))) continue;
    try { out.set(e.nombre, await extraer(l, e)); } catch { /* fichero suelto ilegible: se ignora */ }
  }
  return out;
}

const UTF8 = new TextDecoder('utf-8');
export const textoDe = (z: Zip, nombre: string): string | undefined => { const b = z.get(nombre); return b && UTF8.decode(b); };

/** Parsea un XML del zip. Lanza si viene roto. */
export function xmlDe(z: Zip, nombre: string): Document | undefined {
  const t = textoDe(z, nombre);
  if (t == null) return undefined;
  const doc = new DOMParser().parseFromString(t, 'application/xml');
  if (doc.querySelector('parsererror')) throw new Error(`XML ilegible en ${nombre}`);
  return doc;
}

/** Relaciones de OOXML (`_rels/*.rels`): Id → Target. */
export function relaciones(z: Zip, nombre: string): Map<string, string> {
  const m = new Map<string, string>();
  let doc: Document | undefined;
  try { doc = xmlDe(z, nombre); } catch { return m; }
  for (const r of Array.from(doc?.getElementsByTagName('Relationship') ?? [])) {
    const id = r.getAttribute('Id'), t = r.getAttribute('Target');
    if (id && t) m.set(id, t);
  }
  return m;
}

/** Zip remoto: lee solo el índice y luego cada fichero que se abre, con peticiones Range (el servidor las
 *  admite), así un zip de varios GB se mira por dentro sin bajarlo entero. Si el servidor no da Range
 *  (o es un blob: de un zip dentro de otro zip), se trae entero. */
export async function lectorRemoto(url: string, signal?: AbortSignal): Promise<Lector> {
  const entero = async () => lectorDeBuffer(await (await okFetch(url, { signal })).arrayBuffer());
  if (url.startsWith('blob:') || url.startsWith('data:')) return entero();
  let r: Response;
  try { r = await fetch(url, { signal, headers: { Range: 'bytes=-66100' } }); } catch (e) { if (signal?.aborted) throw e; return entero(); }
  if (r.status !== 206) {
    if (!r.ok) throw new Error(`El servidor ha respondido ${r.status}`);
    return lectorDeBuffer(await r.arrayBuffer());
  }
  const total = Number(/\/(\d+)\s*$/.exec(r.headers.get('Content-Range') || '')?.[1]);
  const cola = new Uint8Array(await r.arrayBuffer());
  if (!total) return entero();
  const colaIni = total - cola.byteLength;
  return {
    total,
    leer: async (ini, fin) => {
      fin = Math.min(fin, total);
      if (fin <= ini) return new Uint8Array(0);
      if (ini >= colaIni) return cola.subarray(ini - colaIni, fin - colaIni);
      const rr = await fetch(url, { signal, headers: { Range: `bytes=${ini}-${fin - 1}` } });
      if (rr.status !== 206) throw new Error(`El servidor ha respondido ${rr.status}`);
      return new Uint8Array(await rr.arrayBuffer());
    },
  };
}
async function okFetch(url: string, init: RequestInit) {
  const r = await fetch(url, init);
  if (!r.ok) throw new Error(`El servidor ha respondido ${r.status}`);
  return r;
}
