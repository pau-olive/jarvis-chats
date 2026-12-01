// Buscador de conversaciones: índice de texto completo (SQLite FTS5 con node:sqlite) de lo que
// dijo Pau y lo que respondió la IA, en todas las conversaciones (nativas de Claude y chats de la app).
// - Índice incremental en <dataDir>/search.db: cada fuente guarda su offset/mtime/tamaño.
//   · .jsonl nativos (los del historial): se leen solo los bytes nuevos, línea a línea.
//   · chats de la app (<dataDir>/chats/<id>/state.json): se reindexan enteros si cambian.
// - Solo texto de usuario y asistente (nada de salidas de herramientas ni razonamiento).
// - Insensible a mayúsculas y tildes (tokenizador unicode61 remove_diacritics 2).
// - Se trabaja en trozos cediendo el bucle de eventos: no bloquea el servidor ni carga la RAM.
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync, type StatementSync } from 'node:sqlite';
import type { ChatSummary, Message, SearchHit, SearchResult } from '../../shared/types.ts';
import { config, chatsDir } from './config.ts';
import { history } from './history.ts';
import { chats } from './chats.ts';
import { isNoiseUserText, cleanUserText } from './adapters/claude-transcript.ts';
import { norm, readBytes, sleep } from './util.ts';

const VERSION = 1;               // subir para reconstruir el índice si cambia el formato
const CHUNK = 1024 * 1024;       // lectura de .jsonl en trozos de 1 MB
const MAX_TEXT = 40_000;         // texto máximo indexado por bloque
const BIG_TOOL_LINE = 256 * 1024;
const HL_A = '\u0002';
const HL_B = '\u0003';

interface Src { id: number; path: string; kind: 'n' | 'a'; key: string; mtime: number; size: number; off: number; cur: string | null }

class SearchIndex {
  private db!: DatabaseSync;
  private st!: Record<string, StatementSync>;
  private running: Promise<void> | null = null;
  private again = false;
  private ok = false;
  /** true hasta terminar la primera pasada completa */
  indexing = true;

  start() {
    try {
      this.open();
      this.ok = true;
    } catch (e) {
      console.error('[search] no se pudo abrir el índice:', (e as Error).message);
      return;
    }
    history.onChange(() => this.refreshSoon());
    // primera pasada en cuanto el historial esté listo; luego cada minuto
    const first = setInterval(() => { if (history.ready) { clearInterval(first); this.refresh(); } }, 1000);
    first.unref();
    setInterval(() => this.refresh(), 60_000).unref();
  }

  private open() {
    const file = path.join(config.dataDir, 'search.db');
    this.db = new DatabaseSync(file);
    this.db.exec(`
      PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA cache_size=-24000; PRAGMA temp_store=FILE;
      CREATE TABLE IF NOT EXISTS meta(k TEXT PRIMARY KEY, v TEXT);
    `);
    const ver = (this.db.prepare(`SELECT v FROM meta WHERE k='version'`).get() as { v?: string } | undefined)?.v;
    if (ver !== String(VERSION)) {
      this.db.exec(`DROP TABLE IF EXISTS src; DROP TABLE IF EXISTS m; DROP TABLE IF EXISTS msg;`);
    }
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS src(id INTEGER PRIMARY KEY, path TEXT UNIQUE, kind TEXT, key TEXT, mtime REAL, size INTEGER, off INTEGER, cur TEXT);
      CREATE TABLE IF NOT EXISTS m(id INTEGER PRIMARY KEY, sid INTEGER, mid TEXT, role TEXT, ts INTEGER);
      CREATE INDEX IF NOT EXISTS m_sid ON m(sid);
      CREATE VIRTUAL TABLE IF NOT EXISTS msg USING fts5(body, tokenize="unicode61 remove_diacritics 2");
      INSERT OR REPLACE INTO meta VALUES('version', '${VERSION}');
    `);
    try { fs.chmodSync(file, 0o600); } catch {}
    const p = (s: string) => this.db.prepare(s);
    this.st = {
      srcAll: p(`SELECT id, path, kind, key, mtime, size, off, cur FROM src`),
      srcIns: p(`INSERT INTO src(path, kind, key, mtime, size, off, cur) VALUES(?,?,?,?,?,?,?)`),
      srcUpd: p(`UPDATE src SET mtime=?, size=?, off=?, cur=? WHERE id=?`),
      srcDel: p(`DELETE FROM src WHERE id=?`),
      mIns: p(`INSERT INTO m(sid, mid, role, ts) VALUES(?,?,?,?)`),
      ftsIns: p(`INSERT INTO msg(rowid, body) VALUES(?,?)`),
      ftsDelSrc: p(`DELETE FROM msg WHERE rowid IN (SELECT id FROM m WHERE sid=?)`),
      mDelSrc: p(`DELETE FROM m WHERE sid=?`),
      count: p(`SELECT count(*) n FROM m`),
      find: p(`SELECT msg.rowid AS r, bm25(msg) AS s, src.kind AS kind, src.key AS key
        FROM msg JOIN m ON m.id = msg.rowid JOIN src ON src.id = m.sid WHERE msg MATCH ? LIMIT 50000`),
    };
  }

  private refreshSoon = (() => {
    let t: NodeJS.Timeout | null = null;
    return () => { if (t) return; t = setTimeout(() => { t = null; this.refresh(); }, 5000); t.unref(); };
  })();

  refresh() {
    if (!this.ok) return;
    if (this.running) { this.again = true; return; }
    this.running = this.pass()
      .catch((e) => console.error('[search] pasada:', e))
      .finally(() => {
        this.running = null;
        if (this.again) { this.again = false; this.refresh(); }
      });
  }

  // ---------- indexado ----------
  private async pass() {
    const t0 = Date.now();
    const known = new Map<string, Src>();
    for (const r of this.st.srcAll.all() as unknown as Src[]) known.set(r.path, r);
    const want = new Map<string, { kind: 'n' | 'a'; key: string }>();
    for (const it of history.all()) want.set(it.file, { kind: 'n', key: it.sessionId });
    let dirs: string[] = [];
    try { dirs = fs.readdirSync(chatsDir()); } catch {}
    for (const d of dirs) want.set(path.join(chatsDir(), d, 'state.json'), { kind: 'a', key: d });

    // fuentes que ya no existen
    for (const [p, s] of known) if (!want.has(p)) { this.dropSrc(s.id); known.delete(p); }

    let bytes = 0, files = 0;
    for (const [p, w] of want) {
      let st: fs.Stats;
      try { st = fs.statSync(p); } catch { continue; }
      let s = known.get(p);
      if (s && s.size === st.size && s.mtime === st.mtimeMs) continue;
      if (!s) {
        const r = this.st.srcIns.run(p, w.kind, w.key, 0, 0, 0, null);
        s = { id: Number(r.lastInsertRowid), path: p, kind: w.kind, key: w.key, mtime: 0, size: 0, off: 0, cur: null };
      }
      try {
        bytes += w.kind === 'n' ? await this.indexJsonl(s, st) : this.indexState(s, st);
        files++;
      } catch (e) {
        console.warn('[search]', p, (e as Error).message);
      }
      await sleep(2);
    }
    if (Date.now() - this.warmAt > 10 * 60_000) this.warm();
    if (this.indexing) {
      this.indexing = false;
      const n = (this.st.count.get() as { n: number }).n;
      console.log(`[search] índice listo: ${n} bloques de texto (${files} ficheros, ${(bytes / 1048576).toFixed(0)} MB leídos en ${((Date.now() - t0) / 1000).toFixed(1)} s)`);
    } else if (files) {
      console.log(`[search] +${files} ficheros (${(bytes / 1024).toFixed(0)} KB) en ${Date.now() - t0} ms`);
    }
  }

  /**
   * Lee el índice entero (unos MB) para dejarlo en la caché de SQLite del proceso: con el servidor justo de RAM
   * el sistema expulsa sus páginas y la primera búsqueda iría a disco (segundos). Caliente: milisegundos.
   */
  private warmAt = 0;
  private warm() {
    this.warmAt = Date.now();
    try {
      for (const q of ['SELECT sum(length(block)) FROM msg_data', 'SELECT count(*) FROM msg_idx', 'SELECT sum(length(c0)) FROM msg_content',
        'SELECT sum(length(sz)) FROM msg_docsize', 'SELECT max(length(mid)), max(ts) FROM m', 'SELECT sum(length(key)) FROM src']) this.db.prepare(q).get();
    } catch (e) { console.warn('[search] warm:', (e as Error).message); }
  }

  private dropSrc(id: number) {
    this.st.ftsDelSrc.run(id);
    this.st.mDelSrc.run(id);
    this.st.srcDel.run(id);
  }

  private clearSrc(id: number) {
    this.st.ftsDelSrc.run(id);
    this.st.mDelSrc.run(id);
  }

  private add(sid: number, mid: string | null, role: string, ts: number, text: string) {
    let body = text.replace(/\s+/g, ' ').trim();
    if (!body) return;
    if (body.length > MAX_TEXT) body = body.slice(0, MAX_TEXT);
    const r = this.st.mIns.run(sid, mid, role, ts || 0);
    this.st.ftsIns.run(r.lastInsertRowid, body);
  }

  /** .jsonl nativo de Claude: solo los bytes nuevos; mismo agrupado de mensajes que parseTranscript. */
  private async indexJsonl(s: Src, st: fs.Stats): Promise<number> {
    let off = s.off, cur = s.cur;
    if (st.size < off) { this.clearSrc(s.id); off = 0; cur = null; }
    const start = off;
    while (off < st.size) {
      const end = Math.min(st.size, off + CHUNK);
      let buf = readBytes(s.path, off, end);
      let cut = buf.lastIndexOf(0x0a);
      if (cut < 0) {
        // línea más larga que el trozo: buscar su final; si es gigantesca (salida de herramienta), se salta
        let p = end, nl = -1;
        while (p < st.size) {
          const e2 = Math.min(st.size, p + CHUNK);
          const i = readBytes(s.path, p, e2).indexOf(0x0a);
          if (i >= 0) { nl = p + i; break; }
          p = e2;
        }
        if (nl < 0) break; // última línea aún sin terminar
        if (nl - off > 8 * CHUNK) { off = nl + 1; continue; }
        buf = readBytes(s.path, off, nl + 1);
        cut = nl - off;
      }
      const text = buf.subarray(0, cut).toString('utf8');
      this.db.exec('BEGIN');
      try {
        for (const line of text.split('\n')) cur = this.jsonlLine(s.id, line, cur);
        off += cut + 1;
        this.st.srcUpd.run(0, 0, off, cur, s.id); // a medias: se retoma desde off
        this.db.exec('COMMIT');
      } catch (e) {
        this.db.exec('ROLLBACK');
        throw e;
      }
      await sleep(1);
    }
    this.st.srcUpd.run(st.mtimeMs, st.size, off, cur, s.id);
    return off - start;
  }

  private jsonlLine(sid: number, line: string, cur: string | null): string | null {
    if (!line || line[0] !== '{') return cur;
    const isUser = line.includes('"type":"user"');
    const isAsst = !isUser && line.includes('"type":"assistant"');
    if (!isUser && !isAsst) return cur;
    if (isUser && line.length > BIG_TOOL_LINE && line.includes('"tool_result"')) return cur;
    let j: any;
    try { j = JSON.parse(line); } catch { return cur; }
    if (j.isSidechain) return cur;
    const ts = j.timestamp ? Date.parse(j.timestamp) : 0;
    if (j.type === 'user') {
      if (j.isMeta || j.isCompactSummary) return cur;
      const c = j.message?.content;
      const texts: string[] = typeof c === 'string' ? [c] : Array.isArray(c) ? c.filter((b: any) => b?.type === 'text' && typeof b.text === 'string').map((b: any) => b.text) : [];
      const t = texts.filter((x) => !isNoiseUserText(x)).map(cleanUserText).filter(Boolean).join('\n\n');
      if (!t) return cur;
      this.add(sid, j.uuid || null, 'user', ts, t);
      return null;
    }
    if (j.type === 'assistant') {
      const content = j.message?.content;
      if (!Array.isArray(content)) return cur;
      if (!cur) cur = j.uuid || '';
      for (const b of content) if (b?.type === 'text' && b.text) this.add(sid, cur || null, 'assistant', ts, b.text);
    }
    return cur;
  }

  /** chat de la app: state.json completo (mensajes de Claude/Codex/OpenCode/Jarvis). */
  private indexState(s: Src, st: fs.Stats): number {
    if (st.size > 64 * 1024 * 1024) return 0;
    let rt: { messages?: Message[] };
    try { rt = JSON.parse(fs.readFileSync(s.path, 'utf8')); } catch { return 0; }
    this.db.exec('BEGIN');
    try {
      this.clearSrc(s.id);
      for (const m of rt.messages || []) {
        if (m.role !== 'user' && m.role !== 'assistant') continue;
        for (const p of m.parts || []) if (p.type === 'text' && p.text) this.add(s.id, m.id, m.role, m.createdAt, p.text);
      }
      this.st.srcUpd.run(st.mtimeMs, st.size, st.size, null, s.id);
      this.db.exec('COMMIT');
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
    return st.size;
  }

  // ---------- consulta ----------
  search(qRaw: string, limit = 60): SearchResult {
    const t0 = performance.now();
    const q = qRaw.trim().slice(0, 200);
    const words = tokens(q);
    if (!words.length) return { q, items: [], total: 0, tookMs: 0, indexing: this.indexing };

    // 1) títulos: todas las palabras en el título (sin tildes ni mayúsculas)
    const titleHits = new Map<string, ChatSummary>();
    for (const c of chats.allSummaries()) {
      const t = norm(c.title || '');
      if (words.every((w) => t.includes(w))) titleHits.set(c.id, c);
    }

    // 2) contenido. «Fuerte»: todas las palabras en el mismo mensaje. «Débil» (varias palabras):
    //    todas aparecen en la conversación, aunque sea en mensajes distintos.
    type Agg = { chat: ChatSummary; best: number; bestRow: number; count: number; strong: boolean };
    const agg = new Map<string, Agg>();
    if (this.ok) {
      const resolved = new Map<string, ChatSummary | null>();
      const run = (match: string) => {
        const rows = this.st.find.all(match) as { r: number; s: number; kind: 'n' | 'a'; key: string }[];
        const out = new Map<string, { chat: ChatSummary; best: number; bestRow: number; count: number }>();
        for (const row of rows) {
          const rk = row.kind + row.key;
          let chat = resolved.get(rk);
          if (chat === undefined) { chat = resolveChat(row.kind, row.key) ?? null; resolved.set(rk, chat); }
          if (!chat || chat.hidden) continue;   // los ocultos no salen en el buscador
          const a = out.get(chat.id);
          if (!a) out.set(chat.id, { chat, best: row.s, bestRow: row.r, count: 1 });
          else { a.count++; if (row.s < a.best) { a.best = row.s; a.bestRow = row.r; } }
        }
        return out;
      };
      for (const [id, a] of run(ftsAnd(words))) agg.set(id, { ...a, strong: true });
      if (words.length > 1) {
        const per = words.map((w) => run(ftsAnd([w])));
        const rarest = per.reduce((x, y) => (y.size < x.size ? y : x));
        for (const [id, a] of rarest) {
          if (agg.has(id) || !per.every((m) => m.has(id))) continue;
          agg.set(id, { ...a, count: per.reduce((n, m) => n + (m.get(id)?.count ?? 0), 0), strong: false });
        }
      }
    }

    // orden: primero títulos, luego contenido; dentro de cada grupo, lo más reciente arriba
    const titles = [...titleHits.values()].sort((a, b) => b.updatedAt - a.updatedAt);
    const content = [...agg.values()].filter((a) => !titleHits.has(a.chat.id))
      .sort((a, b) => Number(b.strong) - Number(a.strong) || b.chat.updatedAt - a.chat.updatedAt);
    const total = titles.length + content.length;
    const picked: { chat: ChatSummary; match: SearchHit['match']; a?: Agg }[] = [];
    for (const c of titles) { if (picked.length >= limit) break; const a = agg.get(c.id); picked.push({ chat: c, match: a ? 'both' : 'title', a }); }
    for (const a of content) { if (picked.length >= limit) break; picked.push({ chat: a.chat, match: 'content', a }); }

    // fragmentos solo de las filas elegidas
    const rowIds = picked.map((p) => p.a?.bestRow).filter((x): x is number => x != null);
    const snip = new Map<number, { snippet: string; mid: string | null; role: string; ts: number }>();
    if (rowIds.length) {
      const match = words.map((w) => `"${w.replace(/"/g, '')}"*`).join(' OR ');
      const rs = this.db.prepare(`
        SELECT msg.rowid AS r, snippet(msg, 0, '${HL_A}', '${HL_B}', '…', 18) AS sn, m.mid AS mid, m.role AS role, m.ts AS ts
        FROM msg JOIN m ON m.id = msg.rowid
        WHERE msg MATCH ? AND msg.rowid IN (${rowIds.map(() => '?').join(',')})`).all(match, ...rowIds) as { r: number; sn: string; mid: string | null; role: string; ts: number }[];
      for (const r of rs) snip.set(r.r, { snippet: r.sn, mid: r.mid, role: r.role, ts: r.ts });
    }
    const items: SearchHit[] = picked.map((p) => {
      const s = p.a ? snip.get(p.a.bestRow) : undefined;
      return {
        chat: p.chat, match: p.match,
        messageId: s?.mid || undefined,
        role: s ? (s.role === 'user' ? 'user' : 'assistant') : undefined,
        snippet: s?.snippet,
        at: s?.ts || undefined,
        count: p.a?.count,
      };
    });
    const tookMs = Math.round(performance.now() - t0);
    if (tookMs > 800) console.log(`[search] búsqueda lenta (${tookMs} ms): «${q}»`);
    return { q, items, total, tookMs, indexing: this.indexing };
  }
}

/** Consulta FTS5: todas las palabras, cada una como prefijo («wall» encuentra «wallapop»). */
function ftsAnd(words: string[]): string {
  return words.map((w) => `"${w.replace(/"/g, '')}"*`).join(' ');
}

/** Palabras de la búsqueda, normalizadas (sin tildes, minúsculas). */
export function tokens(q: string): string[] {
  const ws = norm(q).split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  const long = ws.filter((w) => w.length >= 2);
  return [...new Set(long.length ? long : ws)].slice(0, 8);
}

function resolveChat(kind: 'n' | 'a', key: string): ChatSummary | undefined {
  if (kind === 'a') return chats.getSummary(key);
  const app = chats.bySession(key);
  if (app) return chats.getSummary(app);
  return chats.getSummary(`n-${key}`);
}

export const searchIndex = new SearchIndex();
