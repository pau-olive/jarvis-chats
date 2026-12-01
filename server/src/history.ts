// Índice del HISTORIAL de conversaciones nativas de Claude Code (todas las cuentas).
// Lee solo cabeza y cola de cada .jsonl y guarda un índice incremental en
// ~/.jarvis-chats/history-index.json para no releer GB en cada arranque.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { config } from './config.ts';
import { claudeAccounts } from './adapters/claude.ts';
import { isNoiseUserText, cleanUserText } from './adapters/claude-transcript.ts';
import { sinEtiquetaEquipo } from './equipo.ts';
import { readJson, writeJsonAtomic, debounce, clip, oneLine, readRange, sleep, isWorkPath } from './util.ts';
import type { ChatGroup } from '../../shared/types.ts';

/** etiqueta de grupo que se antepone al título en el /resume de Claude: «[Personal] …» / «[Trabajo] …» (no se enseña en la app) */
export const TAG_RE = /^\[(Personal|Trabajo)\]\s*/;

export interface NativeItem {
  id: string;            // id de chat en la app: n-<sessionId>
  sessionId: string;
  agent: string;         // claude:<cuenta>
  account: string;
  file: string;
  project: string;
  cwd: string;           // cwd original de la conversación
  resumeCwd: string;     // cwd con el que se retoma (el del proyecto donde está el fichero)
  /** si el cwd original no existe en ESTA máquina (sincronizada desde otro host), su ruta original;
   *  undefined si resumeCwd es de verdad el cwd original (misma máquina, o ya es accesible aquí) */
  cwdAway?: string;
  title: string;
  /** customTitle tal cual está en el fichero (con la etiqueta de grupo si la tiene) */
  customTitle?: string;
  preview?: string;
  updatedAt: number;
  size: number;
  origin: string;
  /** grupo por defecto (sin elección manual): 'trabajo' si el cwd/proyecto es de trabajo */
  group: ChatGroup;
}

interface Entry {
  mtimeMs: number; size: number; sessionId: string; account: string; project: string;
  cwd?: string; entrypoint?: string; firstUser?: string; lastPrompt?: string;
  aiTitle?: string; customTitle?: string; summary?: string; titleAt?: number;
  /** hora del último mensaje real (user/assistant): la del archivo cambia con títulos/etiquetas y sincronizaciones */
  lastAt?: number;
  /** algún cwd de la conversación (de lo leído) es de trabajo → grupo «trabajo» por defecto. undefined = sin calcular */
  work?: boolean;
}

const INDEX_FILE = () => path.join(config.dataDir, 'history-index.json');
// conversaciones automáticas que no se listan: scripts de control, el workspace de OpenClaw y /tmp
const HOME_ENC = os.homedir().replace(/[^a-zA-Z0-9]/g, '-');
const EXCLUDED_PROJECTS = [new RegExp(`^${HOME_ENC}-jarvis-control`), new RegExp(`^${HOME_ENC}--openclaw-workspace$`), /^-tmp/];
const HEAD = 96 * 1024;
const TAIL = 192 * 1024;
const FULL_SCAN_MAX = 24 * 1024 * 1024;

const encodeProject = (p: string) => p.replace(/[^a-zA-Z0-9]/g, '-');

export function originFor(cwd: string | undefined): string {
  if (!cwd) return 'Servidor';
  if (cwd === '/root' || cwd.startsWith('/root/')) return 'PC (sincronizada)';
  return 'Servidor';
}

/** Marca e.work si alguna línea lleva un cwd de trabajo (barato: solo mira el campo "cwd"). */
function scanWork(line: string, e: Entry) {
  if (e.work) return;
  const i = line.indexOf('"cwd":"');
  if (i < 0) return;
  const j = line.indexOf('"', i + 7);
  if (j > i && isWorkPath(line.slice(i + 7, j))) e.work = true;
}

const TS_RE = /"timestamp":"([^"]{10,40})"/;

function scanLines(text: string, e: Entry, opts: { head: boolean; posBase: number }) {
  const lines = text.split('\n');
  for (let k = 0; k < lines.length; k++) {
    const line = lines[k];
    if (!line || line[0] !== '{') continue;
    scanWork(line, e);
    if (line.includes('"timestamp":"')) {   // las líneas de título/etiqueta no llevan hora: no cuentan
      const m = TS_RE.exec(line);
      if (m) { const t = Date.parse(m[1]); if (t && (!e.lastAt || t > e.lastAt)) e.lastAt = t; }
    }
    if (opts.head) {
      if (!e.cwd || !e.entrypoint || !e.firstUser) {
        if (line.startsWith('{"type":"api-request') || line.startsWith('{"type":"attachment')) continue;
        if (!line.includes('"type":"user"') && !line.includes('"entrypoint"')) {
          // líneas de título también pueden ir en la cabeza
        } else {
          let j: any; try { j = JSON.parse(line); } catch { continue; }
          if (!e.cwd && j.cwd) e.cwd = j.cwd;
          if (!e.entrypoint && j.entrypoint) e.entrypoint = j.entrypoint;
          if (!e.firstUser && j.type === 'user' && !j.isMeta && !j.isSidechain) {
            const c = j.message?.content;
            const texts = typeof c === 'string' ? [c] : Array.isArray(c) ? c.filter((b: any) => b?.type === 'text').map((b: any) => b.text) : [];
            const t = texts.filter((x: string) => x && !isNoiseUserText(x)).map(cleanUserText).filter(Boolean)[0];
            if (t) e.firstUser = clip(oneLine(t), 120);
          }
          continue;
        }
      }
    }
    if (line.startsWith('{"type":"ai-title"') || line.startsWith('{"type":"summary"') || line.startsWith('{"type":"custom-title"') || line.startsWith('{"type":"last-prompt"')) {
      let j: any; try { j = JSON.parse(line); } catch { continue; }
      if (j.type === 'ai-title' && j.aiTitle) { e.aiTitle = j.aiTitle; e.summary = undefined; }
      else if (j.type === 'summary' && j.summary) { e.summary = j.summary; e.aiTitle = undefined; }
      else if (j.type === 'custom-title' && j.customTitle) e.customTitle = j.customTitle;
      else if (j.type === 'last-prompt' && j.lastPrompt) e.lastPrompt = clip(oneLine(j.lastPrompt), 200);
    }
  }
}

function fullScanTitles(file: string, size: number, e: Entry) {
  // lectura secuencial en trozos de 1 MB solo buscando líneas de título
  let pos = 0, carry = '';
  while (pos < size) {
    const end = Math.min(size, pos + 1024 * 1024);
    const chunk = carry + readRange(file, pos, end);
    const cut = chunk.lastIndexOf('\n');
    scanLines(cut >= 0 ? chunk.slice(0, cut) : '', e, { head: false, posBase: pos });
    carry = cut >= 0 ? chunk.slice(cut + 1) : chunk;
    if (carry.length > 8 * 1024 * 1024) carry = '';
    pos = end;
  }
}

function indexFile(file: string, st: fs.Stats, prev: Entry | undefined, account: string, project: string): Entry {
  const sessionId = path.basename(file, '.jsonl');
  if (prev && prev.size === st.size && prev.mtimeMs === st.mtimeMs) return prev;
  if (prev && st.size > prev.size && prev.cwd) {
    // creció: solo leer lo nuevo (o la cola si es mucho)
    const e: Entry = { ...prev, mtimeMs: st.mtimeMs, size: st.size };
    if (e.work === undefined) computeWork(file, st.size, e);
    if (e.lastAt === undefined) scanLines(readRange(file, Math.max(0, prev.size - TAIL), prev.size), e, { head: false, posBase: 0 });
    const start = Math.max(prev.size, st.size - 4 * 1024 * 1024);
    scanLines(readRange(file, start, st.size), e, { head: false, posBase: start });
    return e;
  }
  const e: Entry = { mtimeMs: st.mtimeMs, size: st.size, sessionId, account, project, work: false };
  const headEnd = Math.min(st.size, HEAD);
  scanLines(readRange(file, 0, headEnd), e, { head: true, posBase: 0 });
  if (st.size > headEnd) {
    const ts = Math.max(headEnd, st.size - TAIL);
    scanLines(readRange(file, ts, st.size), e, { head: false, posBase: ts });
  }
  if (!e.firstUser && st.size > HEAD) {
    // primer mensaje más allá de la cabeza (pegados enormes): ampliar
    scanLines(readRange(file, 0, Math.min(st.size, 1024 * 1024)), e, { head: true, posBase: 0 });
  }
  if (!e.aiTitle && !e.summary && !e.customTitle && st.size > HEAD + TAIL && st.size <= FULL_SCAN_MAX) fullScanTitles(file, st.size, e);
  return e;
}

/** Índices antiguos sin `work`: solo mira los cwd de la cabeza y la cola (lectura acotada, una vez). */
function computeWork(file: string, size: number, e: Entry) {
  e.work = false;
  const headEnd = Math.min(size, HEAD);
  for (const l of readRange(file, 0, headEnd).split('\n')) scanWork(l, e);
  if (!e.work && size > headEnd) for (const l of readRange(file, Math.max(headEnd, size - TAIL), size).split('\n')) scanWork(l, e);
}

/** Tareas en segundo plano lanzadas con `claude -p` (entrypoint sdk-cli) que Pau SÍ quiere ver en la app: sus sessionId
 *  se apuntan en ~/.jarvis-chats/tareas-visibles.json (lo hace ~/tareas-claude/lanzar.sh). Las demás -p (avisos, crons de
 *  Jarvis…) siguen ocultas. */
const VISIBLES_FILE = path.join(process.env.HOME ?? '', '.jarvis-chats', 'tareas-visibles.json');
let visibles = { at: 0, ids: new Set<string>() };
function tareaVisible(sid?: string): boolean {
  if (!sid) return false;
  try {
    const m = fs.statSync(VISIBLES_FILE).mtimeMs;
    if (m !== visibles.at) { const a = JSON.parse(fs.readFileSync(VISIBLES_FILE, 'utf8')); visibles = { at: m, ids: new Set(Array.isArray(a) ? a.map(String) : []) }; }
  } catch { return false; }
  return visibles.ids.has(sid);
}

function included(e: Entry): boolean {
  if (EXCLUDED_PROJECTS.some((r) => r.test(e.project))) return false;
  return e.entrypoint === 'cli' || tareaVisible(e.sessionId);
}

function toItem(file: string, e: Entry, dir: string): NativeItem {
  // Si el cwd original NO coincide con el proyecto donde vive el fichero (p. ej. llegó por conv-sync desde
  // /root de un portátil) y tampoco existe aquí, no hay forma de retomarlo con acceso real: se usa el home de
  // esta cuenta para poder arrancar Claude, pero se deja constancia en cwdAway para que el adaptador avise
  // (si no, la conversación «sigue» en silencio en una carpeta ajena, sin archivos ni procesos de verdad).
  let cwdAway: string | undefined;
  const projCwd = (() => {
    if (e.cwd && encodeProject(e.cwd) === e.project) return e.cwd;
    if (encodeProject(config.home) === e.project) return config.home;
    if (e.cwd && fs.existsSync(e.cwd)) return e.cwd;
    if (e.cwd) cwdAway = e.cwd;
    return config.home;
  })();
  // ni la etiqueta de grupo ni la del equipo («[Le hablo desde: …]», que la app pone delante de lo que lee la IA) salen en el título
  const limpio = (t?: string) => (t ? sinEtiquetaEquipo(t.replace(TAG_RE, '')) : '');
  const title = limpio(e.customTitle) || limpio(e.aiTitle) || limpio(e.summary) || limpio(e.firstUser) || limpio(e.lastPrompt) || 'Conversación sin título';
  return {
    id: `n-${e.sessionId}`,
    sessionId: e.sessionId,
    agent: `claude:${e.account}`,
    account: e.account,
    file,
    project: e.project,
    cwd: e.cwd || projCwd,
    resumeCwd: projCwd,
    cwdAway,
    title: clip(oneLine(title), 80),
    customTitle: e.customTitle,
    preview: limpiaPreview((e.lastPrompt && sinEtiquetaEquipo(e.lastPrompt) && clip(sinEtiquetaEquipo(e.lastPrompt), 160)) || e.firstUser),
    updatedAt: Math.round(e.lastAt && e.lastAt > 0 && e.lastAt <= e.mtimeMs + 60_000 ? e.lastAt : e.mtimeMs),
    size: e.size,
    origin: originFor(e.cwd),
    // por el cwd/proyecto; y si el título nombra un proyecto de trabajo (p. ej. trabajo hecho por ssh desde /root)
    // la etiqueta [Trabajo]/[Personal] del título manda (la puso Pau con el mod, la app o el etiquetador por contenido);
    // si no hay, por el cwd/proyecto/título. Lo que Pau mueva a mano en la app (groups.json) va por encima de esto.
    group: (() => {
      const t = TAG_RE.exec(e.customTitle ?? '')?.[1];
      if (t) return t === 'Trabajo' ? 'trabajo' : 'personal';
      return e.work || isWorkPath(e.cwd) || isWorkPath(e.project) || isWorkPath(title) ? 'trabajo' : 'personal';
    })(),
  };
  void dir;
}

type ChangeListener = (items: NativeItem[]) => void;

class History {
  private entries: Record<string, Entry> = {};
  private items = new Map<string, NativeItem>(); // por id n-<sid>
  /** mtime de TODOS los .jsonl indexados (también los no listados, p. ej. chats creados en la app), por sessionId */
  private sidMtime = new Map<string, number>();
  private listeners = new Set<ChangeListener>();
  private watchers: fs.FSWatcher[] = [];
  private scanning: Promise<void> | null = null;
  private again = false;
  ready = false;
  private save = debounce(() => writeJsonAtomic(INDEX_FILE(), this.entries), 3000);

  constructor() {
    this.entries = readJson<Record<string, Entry>>(INDEX_FILE(), {});
    for (const [f, e] of Object.entries(this.entries)) {
      this.noteMtime(e.sessionId ?? path.basename(f, '.jsonl'), e.mtimeMs);
      if (included(e)) {
        const it = toItem(f, e, '');
        this.items.set(it.id, it);
      }
    }
  }

  private noteMtime(sid: string, m: number) {
    if ((this.sidMtime.get(sid) ?? 0) < m) this.sidMtime.set(sid, m);
  }

  /** Última modificación conocida del .jsonl de una sesión (sin tocar disco: lo que dice el índice). */
  mtimeOf(sid: string): number | undefined { return this.sidMtime.get(sid); }

  /** Sesiones cuyo .jsonl se ha modificado después de `since` (ms). */
  recentSessions(since: number): string[] {
    const out: string[] = [];
    for (const [sid, m] of this.sidMtime) if (m >= since) out.push(sid);
    return out;
  }

  onChange(l: ChangeListener) { this.listeners.add(l); }

  /** conversaciones eliminadas desde la app: no vuelven a salir aunque conv-sync recree el fichero */
  private hidden = new Set<string>(readJson<string[]>(path.join(config.dataDir, 'deleted.json'), []));
  isHidden(sid: string) { return this.hidden.has(sid); }
  hide(sid: string) {
    this.hidden.add(sid);
    writeJsonAtomic(path.join(config.dataDir, 'deleted.json'), [...this.hidden]);
    this.items.delete(`n-${sid}`);
  }
  all(): NativeItem[] { return [...this.items.values()].filter((i) => !this.hidden.has(i.sessionId)); }
  get(id: string): NativeItem | undefined { const i = this.items.get(id); return i && !this.hidden.has(i.sessionId) ? i : undefined; }
  bySession(sid: string): NativeItem | undefined { return this.hidden.has(sid) ? undefined : this.items.get(`n-${sid}`); }
  sizeOf(sid: string): number | undefined { return this.items.get(`n-${sid}`)?.size; }

  start() {
    this.scan().catch((e) => console.error('[history] scan', e));
    setInterval(() => this.scan().catch(() => {}), 60_000).unref();
    this.setupWatch();
    setInterval(() => this.setupWatch(), 10 * 60_000).unref();
  }

  private setupWatch() {
    for (const w of this.watchers) try { w.close(); } catch {}
    this.watchers = [];
    const trigger = debounce(() => this.scan().catch(() => {}), 4000);
    for (const acc of claudeAccounts()) {
      const proj = path.join(acc.dir, 'projects');
      let dirs: string[] = [];
      try { dirs = fs.readdirSync(proj); } catch { continue; }
      try { this.watchers.push(fs.watch(proj, trigger)); } catch {}
      for (const d of dirs) {
        if (EXCLUDED_PROJECTS.some((r) => r.test(d))) continue;
        try { this.watchers.push(fs.watch(path.join(proj, d), (_ev, name) => { if (!name || String(name).endsWith('.jsonl')) trigger(); })); } catch {}
      }
    }
  }

  scan(): Promise<void> {
    if (this.scanning) { this.again = true; return this.scanning; }
    this.scanning = this.doScan().finally(() => {
      this.scanning = null;
      if (this.again) { this.again = false; this.scan().catch(() => {}); }
    });
    return this.scanning;
  }

  private async doScan() {
    const seen = new Set<string>();
    const changed: NativeItem[] = [];
    let work = 0;
    for (const acc of claudeAccounts()) {
      const proj = path.join(acc.dir, 'projects');
      let dirs: string[] = [];
      try { dirs = fs.readdirSync(proj); } catch { continue; }
      for (const d of dirs) {
        const full = path.join(proj, d);
        let files: string[] = [];
        try { files = fs.readdirSync(full).filter((f) => f.endsWith('.jsonl')); } catch { continue; }
        for (const f of files) {
          const file = path.join(full, f);
          seen.add(file);
          let st: fs.Stats;
          try { st = fs.statSync(file); } catch { continue; }
          const prev = this.entries[file];
          if (prev && prev.size === st.size && prev.mtimeMs === st.mtimeMs) {
            if ((prev.work !== undefined && prev.lastAt !== undefined) || !included(prev)) continue;
            if (prev.work === undefined) { try { computeWork(file, st.size, prev); } catch { prev.work = false; } }
            // índices de antes: hora del último mensaje real (una vez; solo la cola)
            if (prev.lastAt === undefined) {
              try { scanLines(readRange(file, Math.max(0, st.size - TAIL), st.size), prev, { head: false, posBase: 0 }); } catch { /* sin leer */ }
              if (prev.lastAt === undefined) prev.lastAt = 0;
              this.save();
            }
            const it = toItem(file, prev, full);
            this.items.set(it.id, it);
            changed.push(it);
            if (++work % 10 === 0) await sleep(5);
            continue;
          }
          if (EXCLUDED_PROJECTS.some((r) => r.test(d)) && prev) { prev.size = st.size; prev.mtimeMs = st.mtimeMs; continue; }
          this.noteMtime(path.basename(f, '.jsonl'), st.mtimeMs);
          let e: Entry;
          try { e = indexFile(file, st, prev, acc.name, d); } catch (err) { console.warn('[history]', file, (err as Error).message); continue; }
          this.entries[file] = e;
          if (included(e)) {
            const it = toItem(file, e, full);
            this.items.set(it.id, it);
            changed.push(it);
          } else this.items.delete(`n-${e.sessionId}`);
          // ceder el bucle de eventos de vez en cuando (el primer escaneo lee bastante)
          if (++work % 10 === 0) await sleep(5);
        }
      }
    }
    for (const f of Object.keys(this.entries)) {
      if (!seen.has(f)) { this.items.delete(`n-${this.entries[f].sessionId}`); this.sidMtime.delete(this.entries[f].sessionId); delete this.entries[f]; }
    }
    if (work) this.save();
    this.ready = true;
    if (changed.length) for (const l of this.listeners) try { l(changed); } catch {}
  }
}

export const history = new History();

/** Vista previa sin restos técnicos: «[Image #1]», «[Pasted text #2 +40 lines]»… */
function limpiaPreview(t?: string): string | undefined {
  if (!t) return t;
  const r = t.replace(/\[(Image|Pasted text|Imagen)[^\]]*\]/gi, ' ').replace(/\s+/g, ' ').trim();
  return r ? clip(r, 120) : 'Imagen';
}
