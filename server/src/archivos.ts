// Archivos entre Pau y las IA, sin límite de tamaño ni de tipo.
//  · IA → Pau: la IA deja (o copia) un fichero en <chat>/salida/ y aparece en el chat como tarjeta descargable.
//  · Pau → IA: se sube en streaming a <chat>/attachments/ y la IA recibe su ruta para leerlo con sus herramientas.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import type { Part } from '../../shared/types.ts';
import { attachmentsDir, salidaDir, config } from './config.ts';

export const MIMES: Record<string, string> = {
  pdf: 'application/pdf', txt: 'text/plain', md: 'text/markdown', csv: 'text/csv', json: 'application/json', xml: 'application/xml',
  html: 'text/html', htm: 'text/html', css: 'text/css', js: 'text/javascript', ts: 'text/plain', py: 'text/x-python', sh: 'text/x-shellscript',
  doc: 'application/msword', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ppt: 'application/vnd.ms-powerpoint', pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  odt: 'application/vnd.oasis.opendocument.text', ods: 'application/vnd.oasis.opendocument.spreadsheet',
  zip: 'application/zip', gz: 'application/gzip', tar: 'application/x-tar', '7z': 'application/x-7z-compressed', rar: 'application/vnd.rar',
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', svg: 'image/svg+xml', bmp: 'image/bmp', heic: 'image/heic',
  mp3: 'audio/mpeg', wav: 'audio/wav', m4a: 'audio/mp4', ogg: 'audio/ogg', mp4: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm', mkv: 'video/x-matroska',
  apk: 'application/vnd.android.package-archive', ipa: 'application/octet-stream', sql: 'application/sql', ipynb: 'application/x-ipynb+json',
};
export const mimeDe = (name: string) => MIMES[path.extname(name).slice(1).toLowerCase()] || 'application/octet-stream';
/** imágenes que se pueden enseñar dentro de la página sin riesgo (el svg NO: puede llevar scripts) */
export const IMAGEN_SEGURA = /^image\/(png|jpeg|webp|gif|bmp)$/;

/** nombre seguro para guardar en disco (sin rutas ni caracteres raros), conservando la extensión */
export function nombreSeguro(name: string): string {
  const base = path.basename(String(name || 'archivo')).normalize('NFC').replace(/[\u0000-\u001f\u007f/\\:*?"<>|]/g, '_').replace(/^\.+/, '_').trim();
  const ext = path.extname(base);
  const stem = base.slice(0, base.length - ext.length).slice(0, 120) || 'archivo';
  return stem + ext.slice(0, 16);
}

/** nombre que puede traer la ruta relativa de una carpeta soltada («carpeta/sub/a.txt»): cada trozo se limpia aparte.
 *  Solo es el nombre que se ENSEÑA (tarjeta y mensaje a la IA); en disco el fichero se guarda siempre como <uuid>.<ext>. */
export function nombreRelativo(name: string): string {
  const trozos = String(name || '').split(/[\\/]+/).filter((t) => t && t !== '.' && t !== '..').slice(-12).map(nombreSeguro);
  return trozos.join('/').slice(-400) || 'archivo';
}

/** id de adjunto seguro para la ruta: <uuid>.<ext> (el nombre bonito viaja aparte, en ?n= y en la tarjeta) */
export function idAdjunto(name: string): string {
  const ext = path.extname(name).slice(1).toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 10) || 'bin';
  return `${crypto.randomUUID()}.${ext}`;
}
/** firma de un adjunto concreto (HMAC): la URL del archivo lleva `s=` y se puede abrir SIN el token maestro (ni en la URL ni en los logs de nginx) */
const CLAVE_ADJUNTOS = crypto.createHash('sha256').update('jc-adjuntos:' + (config.tokens[0] || config.password || 'sin-clave')).digest();
export const firmaAdjunto = (chatId: string, attId: string) => crypto.createHmac('sha256', CLAVE_ADJUNTOS).update(`${chatId}/${attId}`).digest('base64url').slice(0, 27);
export function firmaAdjuntoOk(chatId: string, attId: string, s: string | null): boolean {
  if (!s) return false;
  const a = Buffer.from(firmaAdjunto(chatId, attId)), b = Buffer.from(s);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
export const urlAdjuntoServidor = (chatId: string, attId: string, name: string) =>
  `/api/chats/${chatId}/attachments/${attId}?n=${encodeURIComponent(name)}&s=${firmaAdjunto(chatId, attId)}`;

// ---------- IA → Pau ----------
interface Visto { size: number; mtimeMs: number; veces: number }
const vistos = new Map<string, Map<string, Visto>>();      // chatId -> ruta relativa -> último estado visto
const anunciados = new Map<string, Set<string>>();         // chatId -> firmas ya enviadas (persistido en salida/.enviados.json)

function leerEnviados(chatId: string): Set<string> {
  let s = anunciados.get(chatId);
  if (s) return s;
  s = new Set();
  try { for (const k of JSON.parse(fs.readFileSync(path.join(salidaDir(chatId), '.enviados.json'), 'utf8'))) s.add(String(k)); } catch { /* aún no hay */ }
  anunciados.set(chatId, s);
  return s;
}
function guardarEnviados(chatId: string, s: Set<string>) {
  try { fs.writeFileSync(path.join(salidaDir(chatId), '.enviados.json'), JSON.stringify([...s].slice(-2000))); } catch { /* sin disco: se reintentará */ }
}
function listar(dir: string, rel = '', prof = 0): string[] {
  const out: string[] = [];
  let ents: fs.Dirent[];
  try { ents = fs.readdirSync(path.join(dir, rel), { withFileTypes: true }); } catch { return out; }
  for (const e of ents) {
    if (e.name.startsWith('.') || /\.(part|tmp|crdownload|swp)$/i.test(e.name) || e.name.endsWith('~')) continue;
    const r = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) { if (prof < 2) out.push(...listar(dir, r, prof + 1)); }
    else if (e.isFile()) out.push(r);
  }
  return out;
}

/** Revisa la carpeta de salida de un chat y devuelve los ficheros NUEVOS ya terminados (tamaño estable en dos revisiones seguidas,
 *  o `final` al cerrarse el proceso). Cada uno se enlaza (sin copiar) en attachments/ para servirlo con el mismo mecanismo. */
export function revisarSalida(chatId: string, final = false): Part[] {
  const dir = salidaDir(chatId);
  if (!fs.existsSync(dir)) return [];
  const mapa = vistos.get(chatId) ?? new Map<string, Visto>(); vistos.set(chatId, mapa);
  const enviados = leerEnviados(chatId);
  const nuevos: Part[] = [];
  let cambio = false;
  for (const rel of listar(dir)) {
    let st: fs.Stats;
    try { st = fs.statSync(path.join(dir, rel)); } catch { continue; }
    const firma = `${rel}:${st.size}:${Math.round(st.mtimeMs)}`;
    if (enviados.has(firma)) continue;
    const v = mapa.get(rel);
    const estable = !!v && v.size === st.size && v.mtimeMs === st.mtimeMs;
    mapa.set(rel, { size: st.size, mtimeMs: st.mtimeMs, veces: estable ? v!.veces + 1 : 0 });
    if (!final && !(estable && Date.now() - st.mtimeMs > 1500)) continue;
    try {
      const name = nombreSeguro(path.basename(rel));
      const attId = idAdjunto(name);
      const ad = attachmentsDir(chatId); fs.mkdirSync(ad, { recursive: true, mode: 0o700 });
      const destino = path.join(ad, attId);
      try { fs.linkSync(path.join(dir, rel), destino); } catch { fs.copyFileSync(path.join(dir, rel), destino); }   // enlace duro; si es otro disco, copia
      const mime = mimeDe(name);
      const url = urlAdjuntoServidor(chatId, attId, name);
      nuevos.push(IMAGEN_SEGURA.test(mime) ? { type: 'image', url, name, mime } : { type: 'document', url, name, mime, size: st.size });
      enviados.add(firma); cambio = true;
    } catch (e) { console.warn('[archivos] salida', chatId, rel, (e as Error).message); }
  }
  if (cambio) guardarEnviados(chatId, enviados);
  return nuevos;
}

/** texto que se añade a lo que recibe la IA cuando Pau le adjunta ficheros (ruta absoluta para leerlos con sus herramientas) */
export function textoAdjuntos(chatId: string, files: { id: string; name: string; mime: string; size: number }[]): string {
  if (!files.length) return '';
  const l = files.map((f) => `- ${path.join(attachmentsDir(chatId), f.id)}  (${f.name}, ${f.mime || mimeDe(f.name)}, ${f.size} bytes)`);
  return `\n\n[Pau te adjunta ${files.length === 1 ? 'un archivo' : files.length + ' archivos'}, guardado${files.length === 1 ? '' : 's'} en el servidor. Léelo${files.length === 1 ? '' : 's'} con tus herramientas por su ruta:\n${l.join('\n')}\n]`;
}

/** instrucción para las IA: cómo mandarle archivos a Pau */
export function instruccionSalida(chatId: string): string {
  return `Si quieres enviarle un archivo o documento a Pau (informe, PDF, Excel, imagen, zip…; sin límite de tamaño), guárdalo o cópialo en la carpeta ${salidaDir(chatId)}/ y le aparecerá en el chat como descarga. Hazlo siempre que él pida un documento o cuando un resultado sea mejor como archivo que como texto.`;
}
