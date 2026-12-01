/** Hojas de cálculo (.xlsx, .xlsm, .ods) leídas en el navegador para enseñarlas como tabla.
 *  Es una vista previa: se leen como mucho MAX_FILAS filas y MAX_COLS columnas de cada hoja. */
import { leerZip, relaciones, xmlDe, type Zip } from './zip';

export const MAX_FILAS = 500;
const MAX_COLS = 80;
const MAX_HOJAS = 12;

export interface Hoja { nombre: string; filas: string[][]; recortada: boolean; total: number }
export interface Libro { hojas: Hoja[] }

/** «AB12» → 27 (índice de columna, base 0) */
function columnaDe(ref: string | null, porDefecto: number): number {
  if (!ref) return porDefecto;
  let n = 0, i = 0;
  for (; i < ref.length; i++) {
    const c = ref.charCodeAt(i);
    if (c < 65 || c > 90) break;
    n = n * 26 + (c - 64);
  }
  return i ? n - 1 : porDefecto;
}

const hijos = (e: Element, etiqueta: string) => Array.from(e.children).filter((c) => c.localName === etiqueta);
const texto = (e: Element | null | undefined) => (e ? (e.textContent ?? '') : '');

// ---------- números y fechas de Excel ----------
const FECHA_FIJO = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 45, 46, 47]);
/** ¿este formato de celda pinta una fecha/hora? (se quitan literales entre comillas y secciones [..]) */
function esFormatoFecha(code: string): boolean {
  const limpio = code.replace(/"[^"]*"/g, '').replace(/\[[^\]]*\]/g, '').replace(/\\./g, '');
  return /[ymdhs]/i.test(limpio);
}
const dosDig = (n: number) => String(n).padStart(2, '0');
/** número de serie de Excel → texto legible (base 1899-12-30, con el bug del año bisiesto 1900 ya incluido) */
function fechaExcel(serie: number): string {
  const ms = Math.round((serie - 25569) * 86_400_000);
  const d = new Date(ms);
  if (!Number.isFinite(d.getTime())) return String(serie);
  const dia = `${dosDig(d.getUTCDate())}/${dosDig(d.getUTCMonth() + 1)}/${d.getUTCFullYear()}`;
  const frac = Math.abs(serie % 1);
  if (frac < 1e-6) return dia;
  const hora = `${dosDig(d.getUTCHours())}:${dosDig(d.getUTCMinutes())}`;
  return serie < 1 ? (d.getUTCSeconds() ? `${hora}:${dosDig(d.getUTCSeconds())}` : hora) : `${dia} ${hora}`;
}
function numero(v: string): string {
  const n = Number(v);
  if (!Number.isFinite(n)) return v;
  // se quita la basura de coma flotante (0.30000000000000004) sin tocar los enteros grandes
  const s = Number.isInteger(n) ? String(n) : String(Number(n.toPrecision(12)));
  return s.replace('.', ',');
}

// ---------- XLSX ----------
function cadenasCompartidas(z: Zip): string[] {
  const doc = xmlDe(z, 'xl/sharedStrings.xml');
  if (!doc) return [];
  return Array.from(doc.getElementsByTagName('si')).map((si) =>
    Array.from(si.getElementsByTagName('t')).filter((t) => t.parentElement?.localName !== 'rPh').map((t) => t.textContent ?? '').join(''));
}

/** Para cada estilo de celda (cellXfs), si pinta fecha */
function estilosFecha(z: Zip): boolean[] {
  const doc = xmlDe(z, 'xl/styles.xml');
  if (!doc) return [];
  const propios = new Map<number, string>();
  for (const f of Array.from(doc.getElementsByTagName('numFmt'))) {
    const id = Number(f.getAttribute('numFmtId'));
    if (Number.isFinite(id)) propios.set(id, f.getAttribute('formatCode') ?? '');
  }
  const xfs = doc.getElementsByTagName('cellXfs')[0];
  return Array.from(xfs?.getElementsByTagName('xf') ?? []).map((xf) => {
    const id = Number(xf.getAttribute('numFmtId') ?? 0);
    if (FECHA_FIJO.has(id)) return true;
    const code = propios.get(id);
    return !!code && esFormatoFecha(code);
  });
}

function hojaXlsx(doc: Document, nombre: string, comp: string[], fechas: boolean[]): Hoja {
  const filas: string[][] = [];
  const todas = Array.from(doc.getElementsByTagName('row'));
  let ancho = 0;
  for (const row of todas.slice(0, MAX_FILAS)) {
    const fila: string[] = [];
    let col = 0;
    for (const c of hijos(row, 'c')) {
      col = columnaDe(c.getAttribute('r'), col);
      if (col >= MAX_COLS) break;
      const t = c.getAttribute('t');
      let v = '';
      if (t === 'inlineStr') v = Array.from(c.getElementsByTagName('t')).map((x) => x.textContent ?? '').join('');
      else {
        const crudo = texto(hijos(c, 'v')[0]);
        if (crudo === '') v = '';
        else if (t === 's') v = comp[Number(crudo)] ?? '';
        else if (t === 'b') v = crudo === '1' ? 'VERDADERO' : 'FALSO';
        else if (t === 'str' || t === 'e' || t === 'd') v = crudo;
        else v = fechas[Number(c.getAttribute('s') ?? -1)] ? fechaExcel(Number(crudo)) : numero(crudo);
      }
      while (fila.length < col) fila.push('');
      fila.push(v);
      col++;
    }
    ancho = Math.max(ancho, fila.length);
    filas.push(fila);
  }
  for (const f of filas) while (f.length < ancho) f.push('');
  // filas vacías al final (Excel las guarda igual)
  while (filas.length && filas[filas.length - 1].every((c) => c === '')) filas.pop();
  return { nombre, filas, recortada: todas.length > MAX_FILAS, total: todas.length };
}

async function leerXlsx(buf: ArrayBuffer): Promise<Libro> {
  const z = await leerZip(buf, (n) => n.startsWith('xl/') || n === '[Content_Types].xml');
  const wb = xmlDe(z, 'xl/workbook.xml');
  if (!wb) throw new Error('No se encuentra la hoja dentro del archivo');
  const rels = relaciones(z, 'xl/_rels/workbook.xml.rels');
  const comp = cadenasCompartidas(z);
  const fechas = estilosFecha(z);
  const hojas: Hoja[] = [];
  for (const s of Array.from(wb.getElementsByTagName('sheet')).slice(0, MAX_HOJAS)) {
    const id = s.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships', 'id') ?? s.getAttribute('r:id');
    const destino = (id && rels.get(id)) || '';
    const ruta = destino.replace(/^\/?xl\//, '').replace(/^\//, '');
    const doc = xmlDe(z, `xl/${ruta}`);
    if (doc) hojas.push(hojaXlsx(doc, s.getAttribute('name') || `Hoja ${hojas.length + 1}`, comp, fechas));
  }
  if (!hojas.length) throw new Error('El libro no tiene hojas legibles');
  return { hojas };
}

// ---------- ODS ----------
const REPES = (e: Element, attr: string, tope: number) => Math.min(Math.max(1, Number(e.getAttribute(attr) || 1)), tope);

async function leerOds(buf: ArrayBuffer): Promise<Libro> {
  const z = await leerZip(buf, (n) => n === 'content.xml');
  const doc = xmlDe(z, 'content.xml');
  if (!doc) throw new Error('No se encuentra el contenido del archivo');
  const hojas: Hoja[] = [];
  for (const t of Array.from(doc.getElementsByTagName('table:table')).slice(0, MAX_HOJAS)) {
    const filas: string[][] = [];
    let total = 0, ancho = 0;
    for (const r of hijos(t, 'table-row')) {
      const fila: string[] = [];
      for (const c of Array.from(r.children)) {
        if (c.localName !== 'table-cell' && c.localName !== 'covered-table-cell') continue;
        const v = c.getAttribute('office:value-type') === 'float' && c.getAttribute('office:value')
          ? numero(c.getAttribute('office:value')!)
          : Array.from(c.getElementsByTagName('text:p')).map((p) => p.textContent ?? '').join('\n');
        const rep = REPES(c, 'table:number-columns-repeated', MAX_COLS);
        for (let i = 0; i < rep && fila.length < MAX_COLS; i++) fila.push(v);
      }
      while (fila.length && fila[fila.length - 1] === '') fila.pop();
      const rep = REPES(r, 'table:number-rows-repeated', MAX_FILAS);
      for (let i = 0; i < rep; i++) { total++; if (filas.length < MAX_FILAS) { filas.push(fila.slice()); ancho = Math.max(ancho, fila.length); } }
    }
    for (const f of filas) while (f.length < ancho) f.push('');
    while (filas.length && filas[filas.length - 1].every((c) => c === '')) filas.pop();
    hojas.push({ nombre: t.getAttribute('table:name') || `Hoja ${hojas.length + 1}`, filas, recortada: total > filas.length, total });
  }
  if (!hojas.length) throw new Error('El documento no tiene hojas legibles');
  return { hojas };
}

export const leerLibro = (buf: ArrayBuffer, ext: string): Promise<Libro> => (ext === 'ods' ? leerOds(buf) : leerXlsx(buf));

// ---------- CSV / TSV ----------
/** CSV con comillas al estilo RFC 4180; adivina el separador de la primera línea. */
export function leerCsv(txt: string, sep?: string): { filas: string[][]; recortada: boolean; total: number } {
  const limpio = txt.replace(/^﻿/, '');
  const cabecera = limpio.slice(0, limpio.indexOf('\n') + 1 || limpio.length).replace(/"[^"]*"/g, '');
  const candidatos = [',', ';', '\t', '|'].map((c) => ({ c, n: cabecera.split(c).length })).sort((a, b) => b.n - a.n);
  const s = sep ?? (candidatos[0].n > 1 ? candidatos[0].c : ',');
  const filas: string[][] = [];
  let fila: string[] = [], campo = '', comillas = false, total = 0;
  const finCampo = () => { fila.push(campo); campo = ''; };
  const finFila = () => { finCampo(); total++; if (filas.length < MAX_FILAS) filas.push(fila); fila = []; };
  for (let i = 0; i < limpio.length; i++) {
    const ch = limpio[i];
    if (comillas) {
      if (ch === '"') { if (limpio[i + 1] === '"') { campo += '"'; i++; } else comillas = false; }
      else campo += ch;
    } else if (ch === '"' && campo === '') comillas = true;
    else if (ch === s) finCampo();
    else if (ch === '\n') finFila();
    else if (ch !== '\r') campo += ch;
  }
  if (campo !== '' || fila.length) finFila();
  while (filas.length && filas[filas.length - 1].every((c) => c === '')) { filas.pop(); total--; }
  const ancho = filas.reduce((m, f) => Math.max(m, f.length), 0);
  for (const f of filas) while (f.length < ancho) f.push('');
  return { filas, recortada: total > filas.length, total };
}
