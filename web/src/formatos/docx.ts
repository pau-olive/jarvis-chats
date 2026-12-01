/** Word (.docx) leído en el navegador para enseñarlo con el aspecto de la app.
 *  No es un Word completo: párrafos, títulos, negrita/cursiva, listas, enlaces, tablas e imágenes.
 *  El .doc antiguo (binario) no se puede leer así: se ofrece la descarga. */
import { leerZip, relaciones, xmlDe } from './zip';

export interface Trozo { t: string; b?: boolean; i?: boolean; mono?: boolean; href?: string }
export type Bloque =
  | { k: 'p'; titulo?: number; lista?: 'ul' | 'ol'; sangria?: number; trozos: Trozo[] }
  | { k: 'img'; url: string; alt: string }
  | { k: 'tabla'; filas: string[][] };
export interface Documento { bloques: Bloque[]; urls: string[] }

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const hijo = (e: Element, n: string) => Array.from(e.children).find((c) => c.localName === n);
const val = (e: Element | undefined, n: string) => (e ? hijo(e, n)?.getAttributeNS(W, 'val') ?? hijo(e, n)?.getAttribute('w:val') ?? null : null);
const activo = (pr: Element | undefined, n: string) => { const e = pr && hijo(pr, n); return !!e && e.getAttribute('w:val') !== '0' && e.getAttribute('w:val') !== 'false'; };

function trozosDe(p: Element, rels: Map<string, string>, medios: Map<string, string>, bloques: Bloque[]): Trozo[] {
  const out: Trozo[] = [];
  const recorrer = (nodo: Element, href?: string) => {
    for (const e of Array.from(nodo.children)) {
      if (e.localName === 'hyperlink') {
        const id = e.getAttributeNS(R, 'id') ?? e.getAttribute('r:id');
        const destino = id ? rels.get(id) : undefined;
        recorrer(e, destino && /^https?:/i.test(destino) ? destino : href);
      } else if (e.localName === 'r') {
        const pr = hijo(e, 'rPr');
        const b = activo(pr, 'b') || activo(pr, 'bCs');
        const i = activo(pr, 'i') || activo(pr, 'iCs');
        const mono = /mono|courier|consol/i.test(hijo(pr ?? e, 'rFonts')?.getAttribute('w:ascii') ?? '');
        let t = '';
        for (const x of Array.from(e.children)) {
          if (x.localName === 't') t += x.textContent ?? '';
          else if (x.localName === 'tab') t += '\t';
          else if (x.localName === 'br' || x.localName === 'cr') t += '\n';
          else if (x.localName === 'drawing' || x.localName === 'pict') {
            const blip = x.getElementsByTagName('a:blip')[0] ?? x.getElementsByTagName('v:imagedata')[0];
            const id = blip?.getAttributeNS(R, 'embed') ?? blip?.getAttributeNS(R, 'id') ?? blip?.getAttribute('r:embed') ?? blip?.getAttribute('r:id');
            const destino = id ? rels.get(id) : undefined;
            const url = destino && medios.get(destino.replace(/^\/?word\//, '').replace(/^\//, ''));
            if (url) { if (t) { out.push({ t, b, i, mono, href }); t = ''; } bloques.push({ k: 'img', url, alt: 'Imagen del documento' }); }
          }
        }
        if (t) out.push({ t, b, i, mono, href });
      }
    }
  };
  recorrer(p);
  return out;
}

function parrafo(p: Element, rels: Map<string, string>, medios: Map<string, string>, bloques: Bloque[]) {
  const pr = hijo(p, 'pPr');
  const estilo = val(pr, 'pStyle') ?? '';
  const m = /^(?:Heading|Ttulo|Titulo|berschrift)(\d)$/i.exec(estilo.replace(/\s/g, ''));
  const titulo = estilo.toLowerCase() === 'title' ? 1 : m ? Math.min(6, Number(m[1])) : undefined;
  const estiloLista = /^list(bullet|number|paragraph|continue)/i.test(estilo.replace(/\s/g, ''));
  const num = (pr && hijo(pr, 'numPr')) || estiloLista;
  const sangria = Number(hijo(pr ?? p, 'ind')?.getAttribute('w:left') ?? 0) || undefined;
  const antes = bloques.length;
  const trozos = trozosDe(p, rels, medios, bloques);
  if (!trozos.length && bloques.length > antes) return;                  // párrafo que solo llevaba una imagen
  if (!trozos.length && !num) { if (bloques[bloques.length - 1]?.k !== 'p' || (bloques[bloques.length - 1] as { trozos: Trozo[] }).trozos.length) bloques.push({ k: 'p', trozos: [] }); return; }
  bloques.push({ k: 'p', titulo, lista: num ? (/number|decimal|lowerLetter|upperLetter|lowerRoman/i.test(estilo) ? 'ol' : 'ul') : undefined, sangria: sangria ? Math.min(4, Math.round(sangria / 360)) : undefined, trozos });
}

function tabla(t: Element): Bloque {
  const filas: string[][] = [];
  for (const tr of Array.from(t.children).filter((c) => c.localName === 'tr')) {
    filas.push(Array.from(tr.children).filter((c) => c.localName === 'tc')
      .map((tc) => Array.from(tc.getElementsByTagNameNS(W, 'p')).map((p) => p.textContent ?? '').join('\n').trim()));
  }
  const ancho = filas.reduce((m, f) => Math.max(m, f.length), 0);
  for (const f of filas) while (f.length < ancho) f.push('');
  return { k: 'tabla', filas };
}

const MIME_IMG: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp' };

export async function leerDocx(buf: ArrayBuffer): Promise<Documento> {
  const z = await leerZip(buf, (n) => n.startsWith('word/'));
  const doc = xmlDe(z, 'word/document.xml');
  if (!doc) throw new Error('No se encuentra el documento dentro del archivo');
  const rels = relaciones(z, 'word/_rels/document.xml.rels');
  const medios = new Map<string, string>();
  const urls: string[] = [];
  for (const [nombre, datos] of z) {
    const ext = nombre.split('.').pop()?.toLowerCase() ?? '';
    if (!nombre.startsWith('word/media/') || !MIME_IMG[ext] || datos.byteLength > 12 * 1024 * 1024) continue;
    const url = URL.createObjectURL(new Blob([datos as BlobPart], { type: MIME_IMG[ext] }));
    medios.set(nombre.slice(5), url); urls.push(url);
  }
  const cuerpo = doc.getElementsByTagNameNS(W, 'body')[0];
  if (!cuerpo) throw new Error('El documento está vacío');
  const bloques: Bloque[] = [];
  for (const e of Array.from(cuerpo.children)) {
    if (e.localName === 'p') parrafo(e, rels, medios, bloques);
    else if (e.localName === 'tbl') bloques.push(tabla(e));
    if (bloques.length > 4000) break;
  }
  while (bloques.length && bloques[bloques.length - 1].k === 'p' && !(bloques[bloques.length - 1] as { trozos: Trozo[] }).trozos.length) bloques.pop();
  if (!bloques.length) throw new Error('El documento no tiene texto que enseñar');
  return { bloques, urls };
}
