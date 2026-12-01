// Arrastrar y soltar archivos (y carpetas) sobre la vista de un chat, en escritorio (navegador y app de Windows).
// En táctil no hay arrastre: los manejadores existen pero nunca se disparan, así que en el móvil nada cambia.
import { useEffect, useRef, useState, type DragEvent } from 'react';
import { toast } from '../toast';
import { IcPaperclip } from './Icons';

/** un archivo que llega soltado/pegado; `ruta` = ruta relativa dentro de la carpeta soltada (si vino de una carpeta) */
export interface ArchivoSuelto { file: File; ruta?: string }

const AVISO_MUCHOS = 500;      // más de esto: se pregunta antes de subir
const TOPE = 3000;             // más de esto: no se sube (seguramente es node_modules o similar)

const traeArchivos = (dt: DataTransfer | null) => !!dt && Array.from(dt.types || []).includes('Files');

/** recorre una carpeta (FileSystemDirectoryEntry) recursivamente; readEntries devuelve tandas de ~100 hasta vaciarse */
async function recorrer(entry: FileSystemEntry, base: string, out: ArchivoSuelto[]): Promise<void> {
  if (out.length > TOPE) return;
  if (entry.isFile) {
    const file = await new Promise<File | null>((ok) => (entry as FileSystemFileEntry).file(ok, () => ok(null)));
    if (file) out.push({ file, ruta: base ? `${base}/${file.name}` : undefined });
    return;
  }
  if (!entry.isDirectory) return;
  const lector = (entry as FileSystemDirectoryEntry).createReader();
  const dir = base ? `${base}/${entry.name}` : entry.name;
  for (;;) {
    const tanda = await new Promise<FileSystemEntry[]>((ok) => lector.readEntries(ok, () => ok([])));
    if (!tanda.length) break;
    for (const e of tanda) { await recorrer(e, dir, out); if (out.length > TOPE) return; }
  }
}

/** Saca los archivos de un drop. Las entradas hay que pedirlas YA (los items caducan al salir del evento); se recorren después. */
export async function archivosDelDrop(dt: DataTransfer): Promise<ArchivoSuelto[] | null> {
  const items = Array.from(dt.items || []).filter((it) => it.kind === 'file');
  const entradas = items.map((it) => (typeof it.webkitGetAsEntry === 'function' ? it.webkitGetAsEntry() : null));
  const sueltos = items.map((it) => it.getAsFile());
  const out: ArchivoSuelto[] = [];
  if (entradas.some((e) => e?.isDirectory)) {
    for (let i = 0; i < items.length; i++) {
      const e = entradas[i];
      if (e?.isDirectory) await recorrer(e, '', out);
      else if (sueltos[i]) out.push({ file: sueltos[i]! });
      if (out.length > TOPE) break;
    }
  } else {
    // sin carpetas: lo de siempre (items o, en navegadores viejos, files)
    const fs = sueltos.filter((f): f is File => !!f);
    for (const file of fs.length ? fs : Array.from(dt.files || [])) out.push({ file });
  }
  if (out.length > TOPE) { toast(`Demasiados archivos (más de ${TOPE}). Comprímelos en un .zip y suéltalo.`); return null; }
  if (out.length > AVISO_MUCHOS && !window.confirm(`Vas a adjuntar ${out.length} archivos. ¿Seguir?`)) return null;
  return out;
}

/** Bloquea que el navegador/Electron abra un archivo soltado fuera de una zona de chat (navegaría a file://). Una sola vez. */
let bloqueoGlobal = false;
function bloquearAperturaGlobal() {
  if (bloqueoGlobal || typeof window === 'undefined') return;
  bloqueoGlobal = true;
  const parar = (e: Event) => { if (traeArchivos((e as globalThis.DragEvent).dataTransfer)) e.preventDefault(); };
  window.addEventListener('dragover', parar);
  window.addEventListener('drop', parar);
}

/** Zona de soltado: devuelve los manejadores para el contenedor y la capa «Suelta para adjuntar». */
export function useSoltarArchivos(onArchivos: (a: ArchivoSuelto[]) => void, activo = true) {
  const [encima, setEncima] = useState(false);
  const cuenta = useRef(0);    // dragenter/dragleave saltan en cada hijo: contador para que la capa no parpadee
  const cb = useRef(onArchivos);
  cb.current = onArchivos;
  useEffect(() => { bloquearAperturaGlobal(); }, []);
  useEffect(() => { if (!activo) { cuenta.current = 0; setEncima(false); } }, [activo]);

  const handlers = {
    onDragEnter: (e: DragEvent) => {
      if (!traeArchivos(e.dataTransfer)) return;
      e.preventDefault();
      cuenta.current += 1;
      if (activo) setEncima(true);
    },
    onDragOver: (e: DragEvent) => {
      if (!traeArchivos(e.dataTransfer)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = activo ? 'copy' : 'none';
    },
    onDragLeave: (e: DragEvent) => {
      if (!traeArchivos(e.dataTransfer)) return;
      cuenta.current = Math.max(0, cuenta.current - 1);
      if (cuenta.current === 0) setEncima(false);
    },
    onDrop: (e: DragEvent) => {
      if (!traeArchivos(e.dataTransfer)) return;
      e.preventDefault();
      cuenta.current = 0;
      setEncima(false);
      if (!activo) return;
      void archivosDelDrop(e.dataTransfer).then((a) => { if (a?.length) cb.current(a); });
    },
  };
  const capa = encima ? (
    <div className="drop-capa" aria-hidden>
      <div className="drop-capa-caja"><IcPaperclip size={26} /><b>Suelta para adjuntar</b><span>Archivos, imágenes o carpetas</span></div>
    </div>
  ) : null;
  return { handlers, capa };
}

/** Archivos del portapapeles (captura, imagen copiada, archivos copiados en el explorador). null = es texto: pegado normal. */
export function archivosDelPegado(dt: DataTransfer | null): ArchivoSuelto[] | null {
  if (!dt) return null;
  const files = Array.from(dt.files || []);
  if (!files.length) return null;
  // Word/Excel copian texto + una imagen del trozo: si hay texto, se pega el texto como siempre
  if ((dt.getData('text/plain') || '').trim()) return null;
  return files.map((file) => {
    // las capturas llegan como «image.png»: nombre con fecha para distinguirlas
    if (/^image\.(png|jpe?g|gif|webp)$/i.test(file.name)) {
      const ext = file.name.split('.').pop();
      const n = new Date();
      const p = (x: number) => String(x).padStart(2, '0');
      const nombre = `captura-${n.getFullYear()}${p(n.getMonth() + 1)}${p(n.getDate())}-${p(n.getHours())}${p(n.getMinutes())}${p(n.getSeconds())}.${ext}`;
      return { file: new File([file], nombre, { type: file.type }) };
    }
    return { file };
  });
}

// ---- Chat nuevo: los archivos soltados crean el chat y pasan a su compositor (se recogen al montarse) ----
const entregas = new Map<string, { archivos: ArchivoSuelto[]; texto: string }>();
export function entregarAlChat(chatId: string, archivos: ArchivoSuelto[], texto: string) { entregas.set(chatId, { archivos, texto }); }
export function recogerEntrega(chatId: string) { const e = entregas.get(chatId); entregas.delete(chatId); return e; }
