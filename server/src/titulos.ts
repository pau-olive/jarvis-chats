// Etiqueta cada conversación de Claude con su grupo en el título que enseña el /resume de Claude Code:
//   «[Trabajo] Informe trimestral de ventas» / «[Personal] Práctica KMeans…»  (se escribe como {"type":"custom-title"} al final del .jsonl).
// El grupo es el de la app (también las conversaciones creadas desde el móvil). Se hace SIN provocar divergentes en conv-sync:
//   · solo si nadie la usa (sin proceso vivo, sin tocar hace 10 min) y su última línea está completa;
//   · solo si la copia del hub tiene EXACTAMENTE el mismo tamaño (si no, aún no ha sincronizado y se espera);
//   · una línea añadida al final (append): conv-sync la sube al hub y de ahí a los PCs como cualquier otra línea.
import fs from 'node:fs';
import path from 'node:path';
import { chats } from './chats.ts';
import { history, TAG_RE } from './history.ts';
import { presence } from './presence.ts';
import { findTranscript } from './adapters/claude.ts';
import { isWorkPath, clip, oneLine } from './util.ts';
import { sinEtiquetaEquipo } from './equipo.ts';

// carpeta del hub de conv-sync (deploy/conv-sync) con las conversaciones de los PCs; opcional
const HUB = process.env.JC_SYNC_HUB ?? '';
const IDLE_MS = 10 * 60_000;
const POR_PASADA = Number(process.env.JC_TAG_POR_PASADA || 80);
const NOMBRE: Record<string, string> = { personal: 'Personal', trabajo: 'Trabajo' };

export function etiquetar(): number {
  let hechas = 0;
  for (const s of chats.allSummaries()) {
    if (hechas >= POR_PASADA) break;
    try {
      const c = chats.get(s.id);
      const sid = s.id.startsWith('n-') ? s.id.slice(2) : c?.nativeId;
      if (!sid || !/^[0-9a-f-]{36}$/.test(sid)) continue;
      const it = history.bySession(sid);
      if (!it) continue;
      // sin la etiqueta del equipo: si un custom-title antiguo la llevaba, al no coincidir con `deseado` se corrige con una línea nueva
      const base = sinEtiquetaEquipo((s.title || it.title || '').replace(TAG_RE, '')).trim();
      if (!base) continue;
      const deseado = `[${NOMBRE[s.group] ?? 'Personal'}] ${base}`;
      if (it.customTitle === deseado) continue;
      if (chats.abierto(s.id) || presence.procs.has(sid)) continue;
      const file = c?.nativeId ? (findTranscript(c.account, c.nativeId) ?? it.file) : it.file;
      const st = fs.statSync(file);
      if (Date.now() - st.mtimeMs < IDLE_MS) continue;
      // la copia del hub debe estar al día (mismo tamaño); si el hub no la tiene (otra cuenta, no sincronizada) basta con el resto
      const hubFile = HUB ? path.join(HUB, `${sid}.jsonl`) : '';
      if (hubFile && fs.existsSync(hubFile) && fs.statSync(hubFile).size !== st.size) continue;
      // la última línea tiene que estar completa
      const fd = fs.openSync(file, 'r'); const last = Buffer.alloc(1);
      fs.readSync(fd, last, 0, 1, Math.max(0, st.size - 1)); fs.closeSync(fd);
      if (st.size > 0 && last[0] !== 0x0a) continue;
      fs.appendFileSync(file, JSON.stringify({ type: 'custom-title', customTitle: deseado, sessionId: sid }) + '\n');
      hechas++;
    } catch (e) {
      console.warn('[titulos]', s.id, (e as Error).message);
    }
  }
  if (hechas) console.log(`[titulos] ${hechas} conversaciones etiquetadas con su grupo`);
  if (hechas < POR_PASADA) hechas += etiquetarHub(POR_PASADA - hechas);
  return hechas;
}


/** Conversaciones antiguas que SOLO están en el hub (el servidor no las tiene, la app no las conoce): se etiquetan en el propio hub,
 *  pero solo las que llevan >14 días sin tocarse (nadie las está usando) y su última línea está completa. Grupo: el mismo criterio
 *  por defecto de la app (JC_GRUPO_TRABAJO → Trabajo). Si ya llevan etiqueta se respeta (no se cambia de grupo solas). */
const VIEJA_MS = 14 * 86_400_000;
/** términos de trabajo; con >=3 apariciones en lo que se escribió en la conversación (extremos del fichero) → Trabajo
 *  (con la lista real de Pau acertaba ~82 % frente a la clasificación a mano). Configurable con JC_TERMINOS_TRABAJO. */
const FUERTES = new RegExp(process.env.JC_TERMINOS_TRABAJO || 'colaborador|\\bNDA\\b|\\bleads?\\b|gestor|clientes?\\b|informes?\\b|portales|comercial|campa[nñ]a|factura', 'gi');
function porContenido(...trozos: string[]): number {
  let n = 0;
  for (const t of trozos) for (const l of t.split('\n')) if (l.includes('"type":"user"') || l.includes('"type":"assistant"')) n += (l.slice(0, 4000).match(FUERTES) ?? []).length;
  return n;
}
const vistosHub = new Map<string, number>();   // sid -> mtime con el que se evaluó (no se relee lo que no ha cambiado)
function etiquetarHub(restantes: number): number {
  let n = 0;
  let files: string[];
  if (!HUB) return 0;
  try { files = fs.readdirSync(HUB).filter((f) => f.endsWith('.jsonl')); } catch { return 0; }
  for (const f of files) {
    if (n >= restantes) break;
    try {
      const sid = f.slice(0, -6);
      if (!/^[0-9a-f-]{36}$/.test(sid) || history.bySession(sid) || history.isHidden(sid)) continue;
      const file = path.join(HUB, f);
      const st = fs.statSync(file);
      if (st.size === 0 || vistosHub.get(sid) === st.mtimeMs) continue;
      vistosHub.set(sid, st.mtimeMs);
      const fd = fs.openSync(file, 'r');
      const head = Buffer.alloc(Math.min(st.size, 96 * 1024)); fs.readSync(fd, head, 0, head.length, 0);
      const tl = Math.min(st.size, 192 * 1024); const tail = Buffer.alloc(tl); fs.readSync(fd, tail, 0, tl, st.size - tl);
      fs.closeSync(fd);
      if (tail[tl - 1] !== 0x0a) { vistosHub.delete(sid); continue; }
      const th = head.toString('utf8'), tt = tail.toString('utf8');
      const lastOf = (re: RegExp, txt: string) => { let m: RegExpExecArray | null; let r: string | undefined; const g = new RegExp(re.source, 'g'); while ((m = g.exec(txt))) r = m[1]; return r; };
      const ult = lastOf(/"timestamp":"([^"]+)"/, tt);
      if ((ult ? Date.parse(ult) : st.mtimeMs) > Date.now() - VIEJA_MS) continue;               // usada hace <14 días: no se toca
      const custom = lastOf(/"customTitle":"((?:[^"\\]|\\.)*)"/, tt);
      const actual = custom ? (JSON.parse(`"${custom}"`) as string) : undefined;
      const ai = lastOf(/"aiTitle":"((?:[^"\\]|\\.)*)"/, tt) ?? lastOf(/"aiTitle":"((?:[^"\\]|\\.)*)"/, th);
      const crudo = custom ?? ai;
      const primero = /"type":"user"[^\n]*?"content":"((?:[^"\\]|\\.){4,120})"/.exec(th)?.[1];
      const base = sinEtiquetaEquipo(clip(oneLine(JSON.parse(`"${crudo ?? primero ?? 'Conversación sin título'}"`) as string), 80).replace(TAG_RE, '')).trim() || 'Conversación sin título';
      const cwd = /"cwd":"((?:[^"\\]|\\.)*)"/.exec(th)?.[1];
      const grupo = isWorkPath(cwd) || isWorkPath(base) || porContenido(th, tt) >= 3 ? 'Trabajo' : 'Personal';
      const deseado = `[${grupo}] ${base}`;
      if (actual === deseado) continue;
      fs.appendFileSync(file, JSON.stringify({ type: 'custom-title', customTitle: deseado, sessionId: sid }) + '\n');
      n++;
    } catch (e) {
      console.warn('[titulos hub]', f, (e as Error).message);
    }
  }
  if (n) console.log(`[titulos] ${n} conversaciones antiguas (solo en el hub) etiquetadas`);
  return n;
}

export function startTitulos() {
  if (process.env.JC_TAGS === '0') return;
  setTimeout(() => { etiquetar(); setInterval(etiquetar, 5 * 60_000).unref(); }, 120_000).unref();
}
