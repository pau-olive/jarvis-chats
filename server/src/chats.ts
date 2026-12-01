// Gestor de chats: registro, procesos en tmux (runner.mjs), lectura de out.jsonl,
// reconexión tras reinicio, cierre por inactividad y retomado con el id nativo.
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { AdapterCtx, AgentAdapter, ChatActivity, ChatEvent, ChatGroup, ChatRecord, ChatStatus, ChatStop, ChatSummary, DocumentAttachment, Message, Part } from '../../shared/types.ts';
import { avisarFin } from './movil.ts';
import { motivoParada } from './paradas.ts';
import { anotarLimite } from './limites.ts';
import { cuentaParaChatNuevo, preferenciasRotacion, siguienteCuenta } from './rotacion.ts';
import { config, chatDir, attachmentsDir } from './config.ts';
import { bus } from './bus.ts';
import { adapterFor, targetLabelSync } from './adapters/index.ts';
import { history, type NativeItem } from './history.ts';
import { presence, ELSEWHERE_MS } from './presence.ts';
import { parseTranscript } from './adapters/claude-transcript.ts';
import { readShellOutput, TASK_ID } from './adapters/claude-shells.ts';
import { etiquetaEquipo, sinEtiquetaEquipo } from './equipo.ts';
import { generarNombre } from './nombres.ts';
import { textoAdjuntos, urlAdjuntoServidor, revisarSalida, IMAGEN_SEGURA, mimeDe } from './archivos.ts';
import { accountByName, findTranscript } from './adapters/claude.ts';
import { leerMensajeASubagente } from '../../shared/subagentes.ts';
import { newId, writeJsonAtomic, readJson, debounce, clip, oneLine, norm, readBytes, sleep, isWorkPath } from './util.ts';

const pexec = promisify(execFile);

export interface StoredChat extends ChatRecord {
  preview?: string;
  lastActivity?: number;
  /** conversación nativa importada: sus mensajes hasta `upto` bytes son la base del chat */
  base?: { file: string; upto: number };
  /** tras volver a un mensaje (editar) de la base: solo se muestran sus `baseCut` primeros mensajes */
  baseCut?: number;
  /** el título es provisional (el primer mensaje recortado): se cambiará por el nombre que genere la IA (nombres.ts).
   *  Se quita al ponerle nombre, si Pau lo renombra a mano o si el agente trae su propio nombre (Codex threadName…). */
  autoTitle?: boolean;
  /** se paró sin terminar bien (él o un subagente/shell): alerta de la lista hasta que Pau escribe o lo abre (ver ChatStop) */
  stop?: ChatStop;
}

/** título provisional a partir del texto de Pau: nunca con la etiqueta «[Le hablo desde: …]» */
const tituloProvisional = (t: string) => clip(oneLine(sinEtiquetaEquipo(t)), 60);

/** dispositivo donde se usó por última vez una conversación, con la hora (ms) de ese uso: gana siempre el más reciente */
interface DeviceMark { d: string; at: number }

interface Runtime {
  running: boolean;
  ino?: number;
  offset: number;
  state: Record<string, unknown>;
  messages: Message[];
}

interface Live {
  chat: StoredChat;
  rt: Runtime;
  ctx: AdapterCtx;
  adapter: AgentAdapter;
  sock?: net.Socket;
  sockReady?: Promise<net.Socket>;
  watcher?: fs.FSWatcher;
  poll?: NodeJS.Timeout;
  stderr: string[];
  reading: boolean;
  readAgain: boolean;
  saveState: () => void;
  lock: Promise<unknown>;
  stopTimer?: NodeJS.Timeout;
  /** cambio de cuenta pedido en pleno turno: se aplica al quedar el chat libre */
  switchTo?: string;
  /** se resuelve cuando el proceso termina tras un stop() (p. ej. cambio de modelo) */
  stopping?: Promise<void>;
  exited?: () => void;
  /** último mensaje escrito al proceso: si el proceso muere sin haberlo empezado, se relanza y se reenvía una vez */
  lastSend?: { at: number; args: Parameters<AgentAdapter['sendUserMessage']>; retried?: boolean; msgId: string };
  /** preguntas /btw de este proceso (Claude las usa como contexto de la siguiente) */
  btw?: { question: string; response: string }[];
  /** cuándo empezó el turno en curso: el aviso de fin al móvil dice el motivo si hubo una parada desde entonces */
  turnoDesde?: number;
}

const BUSY: ChatStatus[] = ['running', 'waiting_permission', 'waiting_answer', 'waking_model'];
const CHATS_FILE = () => path.join(config.dataDir, 'chats.json');
/** grupo elegido a mano para conversaciones nativas aún no abiertas desde la app (id n-<sid> → grupo) */
const GROUPS_FILE = () => path.join(config.dataDir, 'groups.json');
const DEVICES_FILE = () => path.join(config.dataDir, 'devices.json');
export const isGroup = (g: unknown): g is ChatGroup => g === 'personal' || g === 'trabajo';
const tmuxName = (id: string) => `jc-${id}`;

async function tmux(...args: string[]) {
  return pexec('tmux', ['-L', config.tmuxSocket, ...args], { timeout: 10_000 });
}
async function tmuxHas(id: string): Promise<boolean> {
  try { await tmux('has-session', '-t', `=${tmuxName(id)}`); return true; }
  catch (e) {
    const t = String((e as { stderr?: unknown }).stderr ?? '') + String((e as Error).message ?? '');
    if (/can't find session|no server running|session not found|no sessions/i.test(t)) return false;
    // timeout, EAGAIN, EMFILE…: NO se da por muerto un proceso que quizá sigue vivo (declararlo «perdido» borraría su estado)
    console.warn('[tmuxHas] error no concluyente, se supone vivo:', t.slice(0, 120));
    return true;
  }
}

function lastText(m: Message | undefined): string | undefined {
  if (!m) return undefined;
  for (let i = m.parts.length - 1; i >= 0; i--) {
    const p = m.parts[i];
    if (p.type === 'text' && p.text.trim()) {
      const sub = leerMensajeASubagente(p.text); // escrito a un subagente: «→ Esperador: texto», no la instrucción para Claude
      return clip(oneLine(sub ? `→ ${sub.descripcion}: ${sub.texto}` : p.text), 120);
    }
    if (p.type === 'permission' && p.status === 'pending') return `Esperando permiso: ${p.title}`;
    if (p.type === 'question' && p.status === 'pending') return `Pregunta: ${p.questions[0]?.question ?? ''}`;
    if (p.type === 'error') return clip(oneLine(p.text.replace(/\*\*/g, '')), 120);
  }
  return undefined;
}


/**
 * Conversaciones de Claude creadas desde la app: se apuntan (fichero vacío) en el almacén central de conv-sync
 * para que conv-sync --servidor las suba y lleguen a los PCs de Pau como las demás (solo sube las que ya existen allí).
 * conv-sync solo añade por prefijo, así que el fichero vacío es seguro. Solo la cuenta por defecto (~/.claude, cwd ~).
 */
const SYNC_HUB = process.env.JC_SYNC_HUB ?? '';
function registrarEnHub(c: StoredChat) {
  try {
    if (!SYNC_HUB || c.kind !== 'claude' || !c.nativeId || !/^[0-9a-f-]{36}$/.test(c.nativeId)) return;
    if (c.account && c.account !== (process.env.JC_CLAUDE_DEFAULT_ACCOUNT || 'principal')) return;
    if (path.resolve(c.cwd) !== path.resolve(config.home) || !fs.existsSync(SYNC_HUB)) return;
    fs.writeFileSync(path.join(SYNC_HUB, `${c.nativeId}.jsonl`), '', { flag: 'wx' });
    console.log(`[chats] ${c.id}: apuntada en conv-sync (${c.nativeId})`);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EEXIST') console.warn('[chats] conv-sync:', (e as Error).message);
  }
}

class ChatManager {
  private chats = new Map<string, StoredChat>();
  private live = new Map<string, Live>();
  private saveChats = debounce(() => writeJsonAtomic(CHATS_FILE(), [...this.chats.values()]), 1000);
  private nativeGroups: Record<string, ChatGroup> = {};
  private saveGroups = debounce(() => writeJsonAtomic(GROUPS_FILE(), this.nativeGroups), 500);
  /**
   * Último dispositivo donde se usó cada conversación de Claude: sessionId → {d, at}. Lo apuntan el mod de las terminales
   * (en cada mensaje), conv-sync (al subir líneas nuevas) y la propia app (al enviar). Gana el uso más reciente.
   */
  private devices: Record<string, DeviceMark> = Object.fromEntries(
    Object.entries(readJson<Record<string, string | DeviceMark>>(DEVICES_FILE(), {}))
      .map(([k, v]) => [k, typeof v === 'string' ? { d: v, at: 0 } : v]),
  );
  private saveDevices = debounce(() => writeJsonAtomic(DEVICES_FILE(), this.devices), 500);
  private originOf(sid: string | undefined, fallback: string): string {
    if (sid && this.devices[sid]) return this.devices[sid].d;
    // sin dato (conversaciones de antes de apuntar el dispositivo): mejor nada que uno inventado
    return /sincronizada/i.test(fallback) ? '' : fallback;
  }
  /** Apunta el dispositivo de una conversación (aunque el servidor aún no la tenga: llega luego por conv-sync). */
  markDevice(sid: string, name: string, at = Date.now()): boolean {
    if (!/^[0-9a-f-]{36}$/.test(sid) || !name.trim()) return false;
    const cur = this.devices[sid];
    if (cur && cur.at > at) return false;
    this.devices[sid] = { d: clip(name.trim(), 30), at };
    this.saveDevices();
    const id = this.bySession(sid);
    const c = id ? this.chats.get(id) : undefined;
    const it = c ? undefined : history.bySession(sid);
    if (c) bus.publish({ type: 'chat.upsert', chat: this.summary(c) });
    else if (it) bus.publish({ type: 'chat.upsert', chat: this.nativeSummary(it) });
    return true;
  }
  setDevice(id: string, name: string, at?: number) {
    const sid = id.startsWith('n-') ? id.slice(2) : this.chats.get(id)?.nativeId;
    if (!sid) throw httpError(404, 'Chat no encontrado');
    this.markDevice(sid, name, at);
  }

  // ---------- arranque ----------
  async init() {
    for (const c of readJson<StoredChat[]>(CHATS_FILE(), [])) this.chats.set(c.id, c);
    this.nativeGroups = readJson<Record<string, ChatGroup>>(GROUPS_FILE(), {});
    history.onChange((items) => {
      for (const it of items) if (!this.chats.has(it.id) && !this.nativeTaken(it.sessionId)) bus.publish({ type: 'chat.upsert', chat: this.nativeSummary(it) });
    });
    // reconectar con los procesos que siguen vivos
    for (const c of this.chats.values()) {
      const rt = this.loadRuntime(c.id);
      if (!rt.running) {
        if (BUSY.includes(c.status)) { c.status = 'idle'; c.stop = { kind: 'restart', text: 'Se cortó al reiniciar el servicio', at: Date.now() }; this.saveChats(); }
        continue;
      }
      const alive = await tmuxHas(c.id);
      const lv = this.attach(c, rt);
      if (!lv) continue;
      console.log(`[chats] reconectando ${c.id} (tmux ${alive ? 'vivo' : 'muerto'}) desde offset ${rt.offset}`);
      this.startTail(lv);
      await this.readOut(lv);
      if (!alive && lv.rt.running) this.onExit(lv, { code: null, lost: true, restart: true });
    }
    setTimeout(() => this.arreglarTitulosConEtiqueta(), 20_000).unref();
    setInterval(() => this.idleSweep().catch((e) => console.error('[idle]', e)), 60_000).unref();
    void this.activityTick();
    setInterval(() => void this.activityTick(), 15_000).unref();
    // vigilante: un chat «en marcha» cuyo tmux ya no existe (OOM-killer, runner caído) se declara perdido en vez de quedarse «trabajando» para siempre
    const fallos = new Map<string, number>();
    setInterval(() => {
      for (const lv of this.live.values()) {
        if (!lv.rt.running || lv.stopping) { fallos.delete(lv.chat.id); continue; }
        void tmuxHas(lv.chat.id).then(async (vivo) => {
          if (vivo) { fallos.delete(lv.chat.id); return; }
          const n = (fallos.get(lv.chat.id) ?? 0) + 1; fallos.set(lv.chat.id, n);
          if (n < 2 || !lv.rt.running) return;           // dos comprobaciones seguidas (60 s) antes de darlo por perdido
          console.warn('[vigilante] el proceso de', lv.chat.id, 'ya no existe: se marca como perdido');
          fallos.delete(lv.chat.id);
          await this.readOut(lv);
          if (lv.rt.running) this.onExit(lv, { code: null, lost: true });
        });
      }
    }, 30_000).unref();
    // archivos que las IA dejan en <chat>/salida/ → aparecen en el chat como descarga
    setInterval(() => { for (const lv of this.live.values()) if (lv.rt.running) this.emitirSalida(lv); }, 2000).unref();
  }

  // ---------- actividad (lista: quién se está usando ahora) ----------
  /** última actividad publicada por chat (solo las distintas de 'none') */
  private acts = new Map<string, string>();
  private ticking = false;

  private ownSessions(): Set<string> {
    const s = new Set<string>();
    for (const lv of this.live.values()) if (lv.rt.running && lv.chat.nativeId) s.add(lv.chat.nativeId);
    return s;
  }

  /** Calcula la actividad sin tocar disco (mapas en memoria). */
  activityOf(id: string, status: ChatStatus, sid?: string, appLast?: number): { activity: ChatActivity; hint?: string } {
    if (status === 'running' || status === 'waking_model') return { activity: 'working' };
    if (status === 'waiting_permission' || status === 'waiting_answer') return { activity: 'waiting' };
    if (sid) {
      const p = presence.procs.get(sid);
      if (p) return { activity: 'elsewhere', hint: p };
      const m = history.mtimeOf(sid);
      const now = Date.now();
      // Uso en otro sitio = el archivo se movió hace poco Y el último mensaje apuntado (mod de las terminales / conv-sync)
      // es de otro dispositivo y reciente. Así no salta por retoques (etiqueta del título, resolución de divergencias)
      // ni por lo que escribe la propia app.
      const mk = this.devices[sid];
      if (m && now - m < ELSEWHERE_MS && m > (appLast ?? 0) + 30_000 && mk && mk.d !== 'App' && now - mk.at < 2 * 3600_000) {
        const min = Math.floor((now - m) / 60_000);
        return { activity: 'elsewhere', hint: `${mk.d} · ${min < 1 ? 'hace un momento' : `hace ${min} min`}` };
      }
    }
    if (this.live.get(id)?.rt.running) return { activity: 'open' };
    return { activity: 'none' };
  }

  private chatActivity(c: StoredChat) {
    const sid = c.nativeId ?? (c.id.startsWith('n-') ? c.id.slice(2) : undefined);
    return this.activityOf(c.id, c.status, sid, c.lastActivity);
  }

  /** Recalcula la actividad de un chat de la app y emite chat.upsert si cambió. */
  private touchActivity(c: StoredChat) {
    const a = this.chatActivity(c).activity;
    if ((this.acts.get(c.id) ?? 'none') === a) return;
    if (a !== 'none') this.acts.set(c.id, a); else this.acts.delete(c.id);
    bus.publish({ type: 'chat.upsert', chat: this.summary(c) });
  }

  /** Sondeo suave: procesos de Claude fuera de la app + .jsonl recientes; emite los cambios. */
  private async activityTick() {
    if (this.ticking) return;
    this.ticking = true;
    try {
      await presence.refresh(this.ownSessions());
      const now = new Map<string, ChatSummary>();
      const taken = new Map<string, StoredChat>();
      for (const c of this.chats.values()) {
        if (c.nativeId) taken.set(c.nativeId, c);
        if (c.id.startsWith('n-')) taken.set(c.id.slice(2), c);
      }
      const consider = (s: ChatSummary | undefined) => { if (s && s.activity && s.activity !== 'none') now.set(s.id, s); };
      for (const c of this.chats.values()) {
        if (c.archived) continue;
        if (this.live.get(c.id)?.rt.running || BUSY.includes(c.status) || c.nativeId) {
          const a = this.chatActivity(c);
          if (a.activity !== 'none') consider(this.summary(c));
        }
      }
      const sids = new Set([...presence.procs.keys(), ...history.recentSessions(Date.now() - ELSEWHERE_MS)]);
      for (const sid of sids) {
        if (taken.has(sid)) continue;
        const it = history.bySession(sid);
        if (it) consider(this.nativeSummary(it));
      }
      // cambios: nuevas, distintas o que dejan de estar activas
      for (const [id, s] of now) {
        if (this.acts.get(id) === s.activity) continue;
        this.acts.set(id, s.activity!);
        bus.publish({ type: 'chat.upsert', chat: s });
      }
      for (const id of [...this.acts.keys()]) {
        if (now.has(id)) continue;
        this.acts.delete(id);
        const s = this.getSummary(id);
        if (s) bus.publish({ type: 'chat.upsert', chat: s });
      }
    } catch (e) {
      console.error('[actividad]', e);
    } finally {
      this.ticking = false;
    }
  }

  private nativeTaken(sessionId: string): boolean {
    if (this.chats.has(`n-${sessionId}`)) return true;
    for (const c of this.chats.values()) if (c.nativeId === sessionId) return true;
    return false;
  }

  // ---------- grupos ----------
  /** Grupo efectivo: el elegido a mano gana; si no, por el cwd/proyecto (JC_GRUPO_TRABAJO → trabajo). */
  private groupOf(c: StoredChat): ChatGroup {
    if (isGroup(c.group)) return c.group;
    if (this.nativeGroups[c.id]) return this.nativeGroups[c.id];
    const it = c.nativeId ? history.bySession(c.nativeId) : undefined;
    if (it) return it.group;
    return isWorkPath(c.cwd) || isWorkPath(c.base?.file) ? 'trabajo' : 'personal';
  }

  private nativeGroupOf(it: NativeItem): ChatGroup {
    return this.nativeGroups[it.id] ?? it.group;
  }

  // ---------- resúmenes y listado ----------
  summary(c: StoredChat): ChatSummary {
    return {
      id: c.id, agent: c.agent, agentLabel: targetLabelSync(c.agent), model: c.model,
      title: sinEtiquetaEquipo(c.title || '') || 'Nuevo chat', preview: c.preview && sinEtiquetaEquipo(c.preview), updatedAt: c.updatedAt,
      status: c.status, origin: this.originOf(c.nativeId, c.origin), bytes: c.nativeId ? history.sizeOf(c.nativeId) : undefined,
      native: false, archived: !!c.archived, pinned: !!c.pinned, hidden: !!c.hidden, group: this.groupOf(c),
      ...this.actFields(this.chatActivity(c)),
      // siempre con `stop` (también null): la web fusiona los upsert
      stop: c.stop ?? (c.status === 'waiting_permission' ? { kind: 'permission', text: 'Esperando tu permiso', at: c.lastActivity ?? c.updatedAt } : null),
    };
  }

  nativeSummary(it: NativeItem): ChatSummary {
    return {
      id: it.id, agent: it.agent, agentLabel: targetLabelSync(it.agent), title: it.title, preview: it.preview,
      updatedAt: it.updatedAt, status: 'idle', origin: this.originOf(it.sessionId, it.origin), bytes: it.size, native: true, archived: false, group: this.nativeGroupOf(it),
      ...this.actFields(this.activityOf(it.id, 'idle', it.sessionId)),
      stop: null,
    };
  }

  private actFields(a: { activity: ChatActivity; hint?: string }): Pick<ChatSummary, 'activity' | 'activityHint'> {
    // siempre con `activity` (también 'none'): la web fusiona los upsert y si faltara se quedaría la anterior
    return a.hint ? { activity: a.activity, activityHint: a.hint } : { activity: a.activity };
  }

  /** `ocultos`: solo los ocultos (la web ya ha puesto la contraseña); sin él, nunca salen */
  list(opts: { q?: string; cursor?: string; archived?: boolean; limit?: number; group?: ChatGroup; ocultos?: boolean }) {
    const limit = Math.min(Math.max(opts.limit || 50, 1), 200);
    const taken = new Set<string>();
    const items: ChatSummary[] = [];
    for (const c of this.chats.values()) {
      if (c.nativeId) taken.add(c.nativeId);
      if (c.id.startsWith('n-')) taken.add(c.id.slice(2));
      if (!!c.hidden !== !!opts.ocultos) continue;
      if (!opts.ocultos && !!c.archived !== !!opts.archived) continue;
      items.push(this.summary(c));
    }
    if (!opts.archived && !opts.ocultos) for (const it of history.all()) if (!taken.has(it.sessionId)) items.push(this.nativeSummary(it));
    let filtered = opts.group ? items.filter((s) => s.group === opts.group) : items;
    if (opts.q && opts.q.trim()) {
      const q = norm(opts.q.trim());
      filtered = filtered.filter((s) => norm(s.title).includes(q));
    }
    filtered.sort((a, b) => b.updatedAt - a.updatedAt || (a.id < b.id ? 1 : -1));
    let start = 0;
    if (opts.cursor) {
      try {
        const [u, id] = Buffer.from(opts.cursor, 'base64url').toString().split('|');
        const ua = Number(u);
        start = filtered.findIndex((s) => s.updatedAt < ua || (s.updatedAt === ua && s.id < id));
        if (start < 0) start = filtered.length;
      } catch { start = 0; }
    }
    const page = filtered.slice(start, start + limit);
    // primera página: añadir las activas aunque sean antiguas (la sección «Activas» de la lista)
    if (!opts.cursor && !opts.q?.trim()) {
      const ids = new Set(page.map((s) => s.id));
      for (const s of filtered.slice(start + limit)) if (s.activity && s.activity !== 'none' && !ids.has(s.id)) page.push(s);
    }
    const last = filtered[Math.min(start + limit, filtered.length) - 1];
    const nextCursor = start + limit < filtered.length && last ? Buffer.from(`${last.updatedAt}|${last.id}`).toString('base64url') : null;
    return { items: page, nextCursor };
  }

  get(id: string): StoredChat | undefined { return this.chats.get(id); }

  /** Todos los resúmenes (app y nativas no retomadas), archivados incluidos: para el buscador. */
  /** al recibir SIGTERM (reinicio/deploy): vuelca YA lo que estaba pendiente en los debounce (mensajes de los últimos segundos) */
  flushAll() {
    try { writeJsonAtomic(CHATS_FILE(), [...this.chats.values()]); } catch (e) { console.warn('[flush] chats.json', (e as Error).message); }
    for (const lv of this.live.values()) {
      if (!this.chats.has(lv.chat.id)) continue;
      try { writeJsonAtomic(path.join(chatDir(lv.chat.id), 'state.json'), lv.rt); } catch (e) { console.warn('[flush] estado', lv.chat.id, (e as Error).message); }
    }
  }

  private emitirSalida(lv: Live, final = false) {
    try {
      for (const part of revisarSalida(lv.chat.id, final)) {
        this.applyEvent(lv, { type: 'message.upsert', message: { id: newId('f'), role: 'assistant', createdAt: Date.now(), parts: [part] } });
      }
    } catch (e) { console.warn('[salida]', lv.chat.id, (e as Error).message); }
  }

  /** ¿hay un proceso vivo de este chat? */
  abierto(id: string): boolean { const lv = this.live.get(id); return !!(lv && lv.rt.running); }

  allSummaries(): ChatSummary[] {
    const taken = new Set<string>();
    const out: ChatSummary[] = [];
    for (const c of this.chats.values()) {
      if (c.nativeId) taken.add(c.nativeId);
      if (c.id.startsWith('n-')) taken.add(c.id.slice(2));
      if (c.hidden) continue;   // los ocultos no salen en el buscador
      out.push(this.summary(c));
    }
    for (const it of history.all()) if (!taken.has(it.sessionId)) out.push(this.nativeSummary(it));
    return out;
  }

  /** Id del chat de la app que lleva una sesión nativa (si la hay). */
  bySession(sessionId: string): string | undefined {
    if (this.chats.has(`n-${sessionId}`)) return `n-${sessionId}`;
    for (const c of this.chats.values()) if (c.nativeId === sessionId) return c.id;
    return undefined;
  }


  exists(id: string): boolean { return this.chats.has(id) || !!history.get(id); }

  getSummary(id: string): ChatSummary | undefined {
    const c = this.chats.get(id);
    if (c) return this.summary(c);
    const it = history.get(id);
    return it ? this.nativeSummary(it) : undefined;
  }

  // ---------- creación ----------
  async create(input: { agent: string; model?: string; text?: string; cwd?: string; title?: string; group?: ChatGroup }): Promise<ChatSummary> {
    const adapter = adapterFor(input.agent);
    if (!adapter) throw httpError(400, `Agente no disponible: ${input.agent}`);
    const kind = input.agent.split(':')[0];
    let account = input.agent.split(':')[1];
    // rotación de cuentas: un chat de Claude no nace en una cuenta ya agotada (pasa a la siguiente con cupo)
    if (kind === 'claude') {
      const pedida = accountByName(account).name;
      const elegida = cuentaParaChatNuevo(pedida);
      if (elegida !== pedida) { account = elegida; input = { ...input, agent: `claude:${elegida}` }; console.log(`[rotación] chat nuevo: ${pedida} sin cupo → ${elegida}`); }
    }
    const now = Date.now();
    const c: StoredChat = {
      id: newId('c'), agent: input.agent, kind: kind as ChatRecord['kind'], account: account || undefined,
      model: input.model || undefined, title: input.title || (input.text && tituloProvisional(input.text)) || 'Nuevo chat',
      ...(input.title ? {} : { autoTitle: true }),
      cwd: input.cwd || config.defaultCwd, createdAt: now, updatedAt: now, status: 'idle', archived: false, origin: 'App',
      group: isGroup(input.group) ? input.group : undefined,
    };
    this.chats.set(c.id, c);
    this.saveChats();
    bus.publish({ type: 'chat.upsert', chat: this.summary(c) });
    if (input.text) this.send(c.id, input.text).catch((e) => this.fail(c.id, e));
    return this.summary(c);
  }

  /** Convierte una conversación nativa del historial en chat de la app (sin arrancar nada). */
  private materialize(id: string): StoredChat | undefined {
    const ex = this.chats.get(id);
    if (ex) return ex;
    const it = history.get(id);
    if (!it) return undefined;
    const c: StoredChat = {
      id: it.id, agent: it.agent, kind: 'claude', account: it.account, nativeId: it.sessionId, title: it.title,
      cwd: it.resumeCwd, createdAt: it.updatedAt, updatedAt: it.updatedAt, status: 'idle', archived: false,
      origin: it.origin, preview: it.preview, base: { file: it.file, upto: it.size }, cwdAway: it.cwdAway,
      group: this.nativeGroups[id],   // solo si se eligió a mano; si no, sigue el valor por defecto del historial
    };
    if (this.nativeGroups[id]) { delete this.nativeGroups[id]; this.saveGroups(); }
    this.chats.set(c.id, c);
    this.saveChats();
    return c;
  }

  // ---------- mensajes ----------
  async messages(id: string, before?: string, limit = 50): Promise<{ items: Message[]; hasMore: boolean; subagentes?: Part[] }> {
    let all: Message[];
    const c = this.chats.get(id);
    if (c) {
      const full = c.base ? await parseTranscript(c.base.file, c.base.upto) : [];
      const base = c.baseCut != null ? full.slice(0, c.baseCut) : full;
      const rt = this.live.get(id)?.rt ?? this.loadRuntime(id);
      all = base.length ? [...base, ...rt.messages] : rt.messages;
    } else {
      const it = history.get(id);
      if (!it) throw httpError(404, 'Chat no encontrado');
      all = await parseTranscript(it.file);
    }
    limit = Math.min(Math.max(limit || 50, 1), 500);
    let end = all.length;
    if (before) { const i = all.findIndex((m) => m.id === before); if (i >= 0) end = i; }
    const start = Math.max(0, end - limit);
    // primera página: también las tarjetas de subagentes de mensajes más antiguos (la lista de subagentes y su botón
    // tienen que verlos aunque Pau no haya subido hasta ellos; 23/11 desaparecían los lanzados hace >30 mensajes)
    const subagentes = !before && start > 0
      ? all.slice(0, start).flatMap((m) => m.parts.filter((p) => p.type === 'tool' && /^(Agent|Task)$/.test(p.name))).slice(-40)
      : undefined;
    return { items: all.slice(start, end), hasMore: start > 0, ...(subagentes?.length ? { subagentes } : {}) };
  }

  /** Ruta en disco de un adjunto subido previamente (ver POST /upload y /upload-doc en http.ts): el id ya incluye su extensión. */
  attachmentPath(chatId: string, attId: string): string {
    if (!/^[A-Za-z0-9._-]+$/.test(attId) || attId.includes('..')) throw httpError(400, 'Adjunto inválido');   // el id viene del cliente: nunca una ruta
    return path.join(attachmentsDir(chatId), attId);
  }

  async send(
    id: string, text: string,
    attachments?: { id: string; name: string; mime: string }[],
    documents?: { id: string; name: string; mime: string; size: number }[],
    files?: { id: string; name: string; mime: string; size: number }[],
    equipo?: string,
  ): Promise<void> {
    const c = this.materialize(id);
    if (!c) throw httpError(404, 'Chat no encontrado');
    if (c.archived) { c.archived = false; }
    // cuenta como actividad YA: el cierre por inactividad no puede colarse entre esto y la escritura al proceso
    c.lastActivity = Date.now();
    // el «continúa» tras cambiar de cuenta va OCULTO: llega a la IA pero no sale como mensaje en el chat (Pau, 29/11)
    const oculto = this.continuando.delete(c.id);
    if (!oculto) this.probadas.delete(c.id);   // Pau escribe: la rotación vuelve a empezar
    this.sending.add(c.id);
    return this.withLock(c, async () => {
      const lv = await this.ensureRunning(c);
      const parts: Part[] = [];
      const images: { mime: string; dataBase64: string }[] = [];
      for (const a of attachments ?? []) {
        const file = this.attachmentPath(c.id, a.id);
        let dataBase64: string;
        try { dataBase64 = fs.readFileSync(file).toString('base64'); } catch { continue; }
        images.push({ mime: a.mime, dataBase64 });
        parts.push({ type: 'image', url: `/api/chats/${c.id}/attachments/${a.id}`, name: a.name, mime: a.mime });
      }
      const docsParaAdapter: DocumentAttachment[] = [];
      for (const d of documents ?? []) {
        parts.push({ type: 'document', url: `/api/chats/${c.id}/attachments/${d.id}`, name: d.name, mime: d.mime, size: d.size });
        try {
          const file = this.attachmentPath(c.id, d.id);
          const dataBase64OrText = d.mime === 'application/pdf' ? fs.readFileSync(file).toString('base64') : fs.readFileSync(file, 'utf8');
          docsParaAdapter.push({ mime: d.mime, name: d.name, dataBase64OrText });
        } catch { /* fichero no encontrado en disco: se avisa igualmente al modelo con el texto */ }
      }
      // ficheros de cualquier tipo y tamaño (subida en streaming): la IA recibe su ruta en el servidor
      const ficheros: { id: string; name: string; mime: string; size: number }[] = [];
      for (const f of files ?? []) {
        try {
          const st = fs.statSync(this.attachmentPath(c.id, f.id));
          const mime = f.mime || mimeDe(f.name);
          ficheros.push({ id: f.id, name: f.name, mime, size: st.size });
          const url = urlAdjuntoServidor(c.id, f.id, f.name);
          parts.push(IMAGEN_SEGURA.test(mime) ? { type: 'image', url, name: f.name, mime } : { type: 'document', url, name: f.name, mime, size: st.size });
        } catch { /* ya no está en disco */ }
      }
      // «[Le hablo desde: …]»: la IA sabe en qué dispositivo está Pau (equipo.ts); Pau no la ve
      // un comando de barra («/compact», «/clear»…) va TAL CUAL: con la etiqueta delante el agente no lo reconoce como comando
      const comando = /^\/[a-z][\w:-]*(\s|$)/i.test(text.trim()) && !ficheros.length && !images.length && !docsParaAdapter.length;
      const textoIA = comando ? text.trim() : (equipo ? etiquetaEquipo(equipo) : '') + text + textoAdjuntos(c.id, ficheros);
      if (text.trim() || parts.length === 0) parts.push({ type: 'text', text });
      // el id del mensaje es el uuid con el que el agente lo guarda (sirve para la cola y para volver a él al editar);
      // si el agente está trabajando, queda «en cola» hasta que lo lee (el adaptador emite user.delivered)
      const uuid = crypto.randomUUID();
      const enCola = BUSY.includes(c.status);
      const msg: Message = { id: uuid, role: 'user', createdAt: Date.now(), parts, ...(enCola ? { queued: true } : {}) };
      c.stop = undefined;   // Pau vuelve a escribir: la alerta de parada ya no hace falta (el upsert de su mensaje la quita de la lista)
      if (!oculto) this.applyEvent(lv, { type: 'message.upsert', message: msg }, true);
      c.lastActivity = Date.now();
      if (c.nativeId && !oculto) this.markDevice(c.nativeId, 'App');
      const args: Parameters<AgentAdapter['sendUserMessage']> = [textoIA, lv.ctx, images.length ? images : undefined, docsParaAdapter.length ? docsParaAdapter : undefined, uuid];
      lv.lastSend = { at: Date.now(), args, msgId: uuid };
      lv.adapter.sendUserMessage(...args);
      if (oculto) { this.saveChats(); return; }
      const provisional = tituloProvisional(text);
      if ((!c.title || c.title === 'Nuevo chat') && provisional) { c.title = provisional; c.autoTitle = true; bus.publish({ type: 'chat.upsert', chat: this.summary(c) }); }
      // nombre de verdad: lo genera Claude (haiku) en segundo plano, como el ai-title de Claude Code; no bloquea el turno
      if (c.autoTitle && provisional) this.nombrarConIA(c, text);
      this.saveChats();
    }).finally(() => this.sending.delete(c.id));
  }
  private sending = new Set<string>();

  private nombrando = new Set<string>();
  /** Pide a la IA un nombre para el chat y lo pone si el título sigue siendo el provisional (no pisa un nombre puesto a mano). */
  private nombrarConIA(c: StoredChat, texto: string) {
    if (this.nombrando.has(c.id)) return;
    this.nombrando.add(c.id);
    void generarNombre(texto, c.kind === 'claude' ? c.account : undefined).then((nombre) => {
      if (this.chats.get(c.id) !== c || !c.autoTitle) return;
      delete c.autoTitle;
      if (nombre && nombre !== c.title) {
        console.log(`[nombres] ${c.id}: «${c.title}» → «${nombre}»`);
        c.title = clip(nombre, 120);
        bus.publish({ type: 'chat.upsert', chat: this.summary(c) });
      }
      this.saveChats();
    }).finally(() => this.nombrando.delete(c.id));
  }

  /** Chats que se quedaron con la etiqueta «[Le hablo desde: …]» en el título (antes de arreglarlo): título limpio + nombre IA. */
  private arreglarTitulosConEtiqueta() {
    let n = 0;
    for (const c of this.chats.values()) {
      if (!/^\s*\[Le hablo desde/.test(c.title || '')) continue;
      const primero = this.loadRuntime(c.id).messages.find((m) => m.role === 'user')?.parts
        .map((p) => (p.type === 'text' ? p.text : '')).join(' ').trim();
      const texto = primero || sinEtiquetaEquipo(c.title);
      c.title = tituloProvisional(texto) || 'Nuevo chat';
      c.autoTitle = true;
      n++;
      bus.publish({ type: 'chat.upsert', chat: this.summary(c) });
      if (texto) this.nombrarConIA(c, texto);
    }
    if (n) { console.log(`[nombres] ${n} chats tenían la etiqueta del equipo en el título: corregidos`); this.saveChats(); }
  }

  async interrupt(id: string) {
    const lv = this.live.get(id);
    if (!lv) return;
    lv.adapter.interrupt(lv.ctx);
  }

  /** ¿La tarea en segundo plano `taskId` es de este chat? (no se lee la salida de otras conversaciones) */
  private async tieneShell(id: string, taskId: string): Promise<boolean> {
    if (!TASK_ID.test(taskId)) return false;
    const { items } = await this.messages(id, undefined, 200);
    return items.some((m) => m.parts.some((p) => p.type === 'tool' && p.shell?.taskId === taskId));
  }

  /** Últimas líneas de la salida de una shell en segundo plano del chat (Claude Code la escribe en un fichero) */
  async shellOutput(id: string, taskId: string, bytes?: number) {
    if (!(await this.tieneShell(id, taskId))) throw httpError(404, 'Esa shell no es de este chat');
    const hint = (this.live.get(id)?.rt.state as { shFiles?: Record<string, string> } | undefined)?.shFiles?.[taskId];
    return readShellOutput(taskId, hint, bytes);
  }

  /** Para una shell en segundo plano (el aviso de fin llega después y la marca como parada) */
  async stopShell(id: string, taskId: string) {
    if (!(await this.tieneShell(id, taskId))) throw httpError(404, 'Esa shell no es de este chat');
    const lv = this.live.get(id);
    if (!lv?.rt.running || !lv.adapter.stopTask) throw httpError(409, 'La shell ya no está corriendo');
    await lv.adapter.stopTask(taskId, lv.ctx);
  }

  /** Arranca (o reutiliza) el proceso del chat sin hacer cola tras un turno en curso. */
  private async liveFor(c: StoredChat): Promise<Live> {
    const lv = this.live.get(c.id);
    if (lv?.rt.running && !lv.stopping) {
      if (lv.stopTimer) { clearTimeout(lv.stopTimer); lv.stopTimer = undefined; }
      return lv;
    }
    return this.withLock(c, () => this.ensureRunning(c));
  }

  /** /btw: pregunta rápida aparte. No interrumpe el turno en curso ni queda en la conversación. */
  async btw(id: string, question: string): Promise<{ response: string }> {
    const c = this.materialize(id);
    if (!c) throw httpError(404, 'Chat no encontrado');
    const lv = await this.liveFor(c);
    if (!lv.adapter.sideQuestion) throw httpError(400, 'Este agente no admite /btw');
    c.lastActivity = Date.now();
    const prev = lv.btw ?? [];
    const response = await lv.adapter.sideQuestion(question, prev.slice(-6), lv.ctx);
    lv.btw = [...prev, { question, response }].slice(-6);
    c.lastActivity = Date.now();
    return { response };
  }

  /**
   * Editar: vuelve la conversación a justo antes de ese mensaje del usuario (Claude olvida ese mensaje y todo lo posterior,
   * igual que «rewind» en Claude Code) y devuelve su texto para corregirlo y reenviarlo.
   */
  async rewind(id: string, messageId: string): Promise<{ text: string }> {
    const c = this.materialize(id);
    if (!c) throw httpError(404, 'Chat no encontrado');
    if (c.kind !== 'claude' && c.kind !== 'codex') throw httpError(400, 'Este agente no permite volver a un mensaje anterior');
    if (BUSY.includes(c.status)) throw httpError(409, 'Está trabajando: páralo o espera a que termine');
    if (!/^([0-9a-f-]{36}|cx-.+)$/.test(messageId)) throw httpError(400, 'Este mensaje no se puede editar');
    const full = c.base ? await parseTranscript(c.base.file, c.base.upto) : [];
    const base = c.baseCut != null ? full.slice(0, c.baseCut) : full;
    const rt = this.live.get(id)?.rt ?? this.loadRuntime(id);
    const all = [...base, ...rt.messages];
    let idx = all.findIndex((m) => m.id === messageId);
    if (idx < 0 || all[idx].role !== 'user') throw httpError(404, 'Mensaje no encontrado');
    const original = all[idx].parts.map((p) => (p.type === 'text' ? p.text : '')).join('\n').trim();
    const lv = await this.liveFor(c);
    if (!lv.adapter.rewind) throw httpError(400, 'Este agente no permite volver a un mensaje anterior');
    const r = await lv.adapter.rewind(messageId, lv.ctx);
    // Codex vuelve por turnos: si el mensaje entró a mitad de un turno, se recorta desde el que abrió ese turno
    if (r.fromMessageId && r.fromMessageId !== messageId) {
      const j = all.findIndex((m) => m.id === r.fromMessageId);
      if (j >= 0 && j < idx) idx = j;
    }
    messageId = all[idx].id;
    if (idx < base.length) { c.baseCut = idx; lv.rt.messages = []; }
    else lv.rt.messages = lv.rt.messages.slice(0, idx - base.length);
    const last = idx > 0 ? all[idx - 1] : undefined;
    c.preview = lastText(last) ?? '';
    c.updatedAt = Date.now();
    c.lastActivity = c.updatedAt;
    this.saveChats();
    writeJsonAtomic(path.join(chatDir(id), 'state.json'), lv.rt);
    bus.publish({ type: 'messages.truncate', chatId: id, fromId: messageId });
    bus.publish({ type: 'chat.upsert', chat: this.summary(c) });
    return { text: r.prefillText ?? original };
  }

  async permission(id: string, requestId: string, decision: 'allow' | 'allow_always' | 'deny') {
    const lv = this.live.get(id);
    if (!lv) throw httpError(409, 'El chat no está activo');
    lv.chat.lastActivity = Date.now();
    lv.adapter.respondPermission(requestId, decision, lv.ctx);
  }

  async answer(id: string, requestId: string, answers: Record<string, string>) {
    const lv = this.live.get(id);
    if (!lv) throw httpError(409, 'El chat no está activo');
    lv.chat.lastActivity = Date.now();
    lv.adapter.respondQuestion(requestId, answers, lv.ctx);
  }

  async patch(id: string, p: { title?: string; archived?: boolean; model?: string; group?: ChatGroup; agent?: string; pinned?: boolean; hidden?: boolean }): Promise<ChatSummary> {
    // nativa aún no abierta y solo cambia el grupo: se guarda aparte, sin convertirla en chat de la app
    const soloGrupo = isGroup(p.group) && p.title === undefined && p.archived === undefined && p.model === undefined && p.agent === undefined && p.pinned === undefined && p.hidden === undefined;
    // fijar/desfijar tampoco es actividad: no reordena la lista por fecha
    const soloFijar = (typeof p.pinned === 'boolean' || typeof p.hidden === 'boolean') && p.group === undefined && p.title === undefined && p.archived === undefined && p.model === undefined && p.agent === undefined;
    const nat = !this.chats.has(id) ? history.get(id) : undefined;
    if (soloGrupo && nat) {
      this.nativeGroups[id] = p.group!;
      this.saveGroups();
      const s = this.nativeSummary(nat);
      bus.publish({ type: 'chat.upsert', chat: s });
      return s;
    }
    const c = this.materialize(id);
    if (!c) throw httpError(404, 'Chat no encontrado');
    if (typeof p.title === 'string' && p.title.trim()) { c.title = clip(p.title.trim(), 120); delete c.autoTitle; }   // a mano: la IA ya no lo cambia
    if (typeof p.archived === 'boolean') c.archived = p.archived;
    if (typeof p.pinned === 'boolean') {
      if (p.pinned) c.pinned = true; else delete c.pinned;
      // al desfijar, la inactividad cuenta desde ahora (no se cierra de golpe por llevar horas quieto)
      const lv = this.live.get(id);
      if (!p.pinned && lv) lv.chat.lastActivity = Date.now();
    }
    if (isGroup(p.group)) c.group = p.group;
    // ocultar/mostrar tampoco reordena (va con soloFijar)
    if (typeof p.hidden === 'boolean') { if (p.hidden) c.hidden = true; else delete c.hidden; }
    if (typeof p.agent === 'string' && p.agent !== c.agent) {
      if (c.kind !== 'claude' || !p.agent.startsWith('claude:')) throw httpError(400, 'Solo se puede cambiar entre cuentas de Claude');
      const lv = this.live.get(id);
      if (BUSY.includes(c.status) && lv) lv.switchTo = p.agent;   // en pleno turno: se aplica al acabar
      else this.applyAccount(c, p.agent);
    }
    if (typeof p.model === 'string' && p.model !== c.model) {
      c.model = p.model || undefined;
      // el modelo se aplica al relanzar: si no hay turno en curso, se cierra ya y se retoma al siguiente mensaje
      const lv = this.live.get(id);
      if (lv && !BUSY.includes(c.status)) this.stop(id).catch(() => {});
    }
    // mover de grupo no es actividad: no reordena la lista
    if (!soloGrupo && !soloFijar) c.updatedAt = Math.max(c.updatedAt, Date.now());
    this.saveChats();
    const s = this.summary(c);
    bus.publish({ type: 'chat.upsert', chat: s });
    return s;
  }

  /** cambia la cuenta de Claude de un chat: copia la conversación a la carpeta de la cuenta nueva y relanza ahí */
  private applyAccount(c: StoredChat, agent: string) {
    const nueva = accountByName(agent.split(':')[1]);
    if (c.nativeId) {
      const src = findTranscript(c.account, c.nativeId);
      if (src) {
        const dest = path.join(nueva.dir, 'projects', path.basename(path.dirname(src)), path.basename(src));
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        if (!fs.existsSync(dest) || fs.statSync(dest).size < fs.statSync(src).size) fs.copyFileSync(src, dest);
      }
    }
    c.agent = `claude:${nueva.name}`;
    c.account = nueva.name;
    this.saveChats();
    if (this.live.has(c.id)) this.stop(c.id).catch(() => {});
    bus.publish({ type: 'chat.upsert', chat: this.summary(c) });
  }

  async remove(id: string) {
    const c = this.chats.get(id) ?? this.materialize(id);
    if (!c) throw httpError(404, 'Chat no encontrado');
    const lv = this.live.get(id);
    if (lv) { if (lv.stopTimer) { clearTimeout(lv.stopTimer); lv.stopTimer = undefined; } lv.switchTo = undefined; this.detach(lv); }
    this.chats.delete(id);          // antes de matar nada: así onExit/resend/temporizadores sabrán que ya no existe
    try { await tmux('kill-session', '-t', `=${tmuxName(id)}`); } catch {}
    this.live.delete(id);
    this.acts.delete(id);
    this.saveChats();
    fs.rmSync(chatDir(id), { recursive: true, force: true });
    // la conversación de Claude no se borra del todo: va a la papelera (~/.jarvis-chats/papelera) y deja de salir en la app
    if (c.kind === 'claude' && c.nativeId) {
      try {
        const f = findTranscript(c.account, c.nativeId);
        if (f) {
          const dir = path.join(config.dataDir, 'papelera');
          fs.mkdirSync(dir, { recursive: true });
          fs.copyFileSync(f, path.join(dir, path.basename(f)));
          fs.rmSync(f, { force: true });
        }
      } catch (e) { console.warn('[chats] papelera:', (e as Error).message); }
      history.hide(c.nativeId);
    }
    if (this.nativeGroups[id]) { delete this.nativeGroups[id]; this.saveGroups(); }
    bus.publish({ type: 'chat.delete', chatId: id });
  }

  // ---------- procesos ----------
  private withLock<T>(c: StoredChat, fn: () => Promise<T>): Promise<T> {
    const prev = this.locks.get(c.id) ?? Promise.resolve();
    const next = prev.catch(() => {}).then(fn);
    this.locks.set(c.id, next);
    return next;
  }
  private locks = new Map<string, Promise<unknown>>();

  private loadRuntime(id: string): Runtime {
    const lv = this.live.get(id);
    if (lv) return lv.rt;
    return readJson<Runtime>(path.join(chatDir(id), 'state.json'), { running: false, offset: 0, state: {}, messages: [] });
  }

  private attach(c: StoredChat, rt: Runtime): Live | undefined {
    const adapter = adapterFor(c.agent);
    if (!adapter) { console.warn(`[chats] sin adaptador para ${c.agent}`); return undefined; }
    const dir = chatDir(c.id);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const lv: Live = {
      chat: c, rt, adapter, stderr: [], reading: false, readAgain: false, lock: Promise.resolve(),
      saveState: debounce(() => writeJsonAtomic(path.join(dir, 'state.json'), lv.rt), 2000),
      ctx: undefined as unknown as AdapterCtx,
    };
    const self = this;
    lv.ctx = {
      chatId: c.id,
      get chat() { return lv.chat; },
      write: (line: string) => self.writeIn(lv, line),
      emit: (ev: ChatEvent) => self.applyEvent(lv, ev),
      setNativeId: (nid: string) => { if (lv.chat.nativeId !== nid) { lv.chat.nativeId = nid; self.saveChats(); registrarEnHub(lv.chat); } },
      setStatus: (s: ChatStatus, detail?: string) => self.setStatus(lv, s, detail),
      get state() { return lv.rt.state; },
    } as AdapterCtx;
    this.live.set(c.id, lv);
    return lv;
  }

  /** El runner viejo aguanta hasta 12 s cerrando a su hijo aunque su tmux ya no exista: lanzar el nuevo mientras vive pisaría su out.jsonl
   *  y su socket y dejaría DOS agentes sobre la misma conversación. Se espera a que muera (y a los 10 s se le mata a la fuerza). */
  private async esperarRunnerViejo(dir: string) {
    const pidFile = path.join(dir, 'runner.pid');
    const esRunner = (pid: number) => { try { return fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').includes('runner.mjs'); } catch { return false; } };
    for (let k = 0; k < 64; k++) {
      let pids: number[] = [];
      try { pids = fs.readFileSync(pidFile, 'utf8').trim().split(/\s+/).map(Number).filter(Boolean); } catch { break; }
      const runner = pids[0];
      if (!runner || !esRunner(runner)) break;                          // ya no existe (o el pid lo ha reutilizado otro proceso): nada que esperar
      if (k === 40) {
        console.warn('[chats] el runner viejo no termina: se le mata a la fuerza', runner);
        if (pids[1]) { try { process.kill(pids[1], 'SIGKILL'); } catch { /* ya no está */ } }
        try { process.kill(runner, 'SIGKILL'); } catch { /* ya no está */ }
      }
      await sleep(250);
    }
    try { fs.unlinkSync(pidFile); } catch { /* ya no está */ }
  }

  private async ensureRunning(c: StoredChat): Promise<Live> {
    let lv = this.live.get(c.id);
    // si se está cerrando (p. ej. cambio de modelo), esperar a que acabe y lanzar uno nuevo: no reutilizar el que muere
    if (lv?.stopping) await Promise.race([lv.stopping, sleep(30_000)]);
    lv = this.live.get(c.id);
    if (lv?.stopTimer && !lv.rt.running) { clearTimeout(lv.stopTimer); lv.stopTimer = undefined; }
    if (lv && lv.rt.running) {
      if (lv.stopTimer) { clearTimeout(lv.stopTimer); lv.stopTimer = undefined; }
      if (await tmuxHas(c.id)) return lv;
      await this.readOut(lv);
      if (lv.rt.running) this.onExit(lv, { code: null, lost: true });
    }
    const rt = lv?.rt ?? this.loadRuntime(c.id);
    lv = lv ?? this.attach(c, rt);
    if (!lv) throw httpError(400, `Agente no disponible: ${c.agent}`);
    const dir = chatDir(c.id);
    const spec = lv.adapter.command(c);
    writeJsonAtomic(path.join(dir, 'launch.json'), spec);
    const out = path.join(dir, 'out.jsonl');
    try { fs.unlinkSync(path.join(dir, 'in.sock')); } catch {}
    try { const st = fs.statSync(out); lv.rt.ino = st.ino; lv.rt.offset = st.size; } catch { lv.rt.ino = undefined; lv.rt.offset = 0; }
    lv.rt.state = {};
    lv.rt.running = true;
    lv.stderr = [];
    const cmd = `exec ${shq(config.nodeBin)} ${shq(config.runnerPath)} ${shq(dir)}`;
    // la tmux del proceso ANTERIOR puede seguir cerrándose (cambio de cuenta/modelo y mensaje al instante): el nombre jc-<id> chocaría.
    // Llegados aquí ningún proceso nuestro vive (si no, habría salido arriba), así que lo que quede con ese nombre es un resto: se espera un poco y, si sigue, se mata.
    for (let k = 0; k < 24 && await tmuxHas(c.id); k++) {
      if (k === 8) { try { await tmux('kill-session', '-t', `=${tmuxName(c.id)}`); } catch {} }
      await sleep(250);
    }
    await this.esperarRunnerViejo(dir);
    try {
      await tmux('new-session', '-d', '-s', tmuxName(c.id), '-x', '160', '-y', '48', '-c', spec.cwd || config.home, cmd);
    } catch (e) {
      if (!/duplicate session/i.test(String((e as Error).message))) { lv.rt.running = false; throw e; }
      // choque a última hora: matar el resto y reintentar una vez
      try { await tmux('kill-session', '-t', `=${tmuxName(c.id)}`); } catch {}
      await sleep(500);
      try { await tmux('new-session', '-d', '-s', tmuxName(c.id), '-x', '160', '-y', '48', '-c', spec.cwd || config.home, cmd); }
      catch (e2) { lv.rt.running = false; throw e2; }
    }
    this.startTail(lv);
    // esperar a que el runner escuche
    const sockPath = path.join(dir, 'in.sock');
    for (let i = 0; i < 100 && !fs.existsSync(sockPath); i++) await sleep(100);
    if (!fs.existsSync(sockPath)) {
      await this.readOut(lv);
      throw httpError(500, 'El proceso del chat no arrancó');
    }
    c.lastActivity = Date.now();
    try { writeJsonAtomic(path.join(dir, 'state.json'), lv.rt); } catch (e) { console.warn('[chats] estado al lanzar:', (e as Error).message); }
    console.log(`[chats] arrancado ${c.id} (${c.agent}${c.nativeId ? `, retoma ${c.nativeId}` : ''})`);
    lv.adapter.onStart?.(lv.ctx);
    this.touchActivity(c);
    return lv;
  }

  private writeIn(lv: Live, line: string) {
    const sockPath = path.join(chatDir(lv.chat.id), 'in.sock');
    const connect = (): Promise<net.Socket> => new Promise((res, rej) => {
      const s = net.connect(sockPath);
      s.once('connect', () => res(s));
      s.once('error', rej);
    });
    if (!lv.sockReady) {
      lv.sockReady = (async () => {
        for (let i = 0; i < 30; i++) {
          try {
            const s = await connect();
            s.on('error', () => {});
            s.on('close', () => { lv.sock = undefined; lv.sockReady = undefined; });
            lv.sock = s;
            return s;
          } catch { await sleep(200); }
        }
        lv.sockReady = undefined;
        throw new Error('No se pudo conectar con el proceso del chat');
      })();
    }
    lv.sockReady.then((s) => s.write(line.endsWith('\n') ? line : line + '\n')).catch((e) => console.error(`[chats] ${lv.chat.id} write:`, e.message));
  }

  private startTail(lv: Live) {
    this.stopTail(lv);
    const dir = chatDir(lv.chat.id);
    try { lv.watcher = fs.watch(dir, () => this.readOut(lv)); } catch {}
    lv.poll = setInterval(() => this.readOut(lv), 1000);
  }

  private stopTail(lv: Live) {
    try { lv.watcher?.close(); } catch {}
    if (lv.poll) clearInterval(lv.poll);
    lv.watcher = undefined; lv.poll = undefined;
  }

  private detach(lv: Live) {
    this.stopTail(lv);
    try { lv.sock?.end(); } catch {}
    lv.sock = undefined; lv.sockReady = undefined;
  }

  /** Lee lo nuevo de out.jsonl (y de out.prev.jsonl si el runner rotó). Solo líneas completas. */
  private async readOut(lv: Live): Promise<void> {
    if (lv.reading) { lv.readAgain = true; return; }
    lv.reading = true;
    try {
      do {
        lv.readAgain = false;
        if (!lv.rt.running) break;
        const dir = chatDir(lv.chat.id);
        const out = path.join(dir, 'out.jsonl');
        let st: fs.Stats;
        try { st = fs.statSync(out); } catch { break; }
        if (lv.rt.ino !== undefined && st.ino !== lv.rt.ino) {
          // el runner rotó: terminar el fichero anterior
          const prev = path.join(dir, 'out.prev.jsonl');
          try {
            const ps = fs.statSync(prev);
            if (ps.ino === lv.rt.ino) this.drain(lv, prev, ps.size, true);
          } catch {}
          if (!lv.rt.running) break;
          lv.rt.offset = 0;
        }
        lv.rt.ino = st.ino;
        if (st.size < lv.rt.offset) lv.rt.offset = 0;
        this.drain(lv, out, st.size, false);
      } while (lv.readAgain && lv.rt.running);
    } catch (e) {
      console.error(`[chats] readOut ${lv.chat.id}`, e);
    } finally {
      lv.reading = false;
    }
  }

  /** Procesa [offset, size) de un fichero de salida, línea a línea completa. */
  private drain(lv: Live, file: string, size: number, whole: boolean) {
    let want = 1024 * 1024;
    while (lv.rt.running && lv.rt.offset < size) {
      const end = Math.min(size, lv.rt.offset + want);
      const buf = readBytes(file, lv.rt.offset, end);
      const nl = buf.lastIndexOf(0x0a);
      if (nl < 0) {
        if (end >= size) {
          if (whole) lv.rt.offset = size; // última línea sin \n de un fichero rotado
          break; // línea a medio escribir: esperar
        }
        want *= 2; // línea gigante: leer más
        continue;
      }
      want = 1024 * 1024;
      const text = buf.subarray(0, nl).toString('utf8');
      lv.rt.offset += nl + 1;
      for (const raw of text.split('\n')) {
        if (!raw) continue;
        let rec: any;
        try { rec = JSON.parse(raw); } catch { continue; }
        if (rec.s === 'o' && typeof rec.l === 'string') {
          try { lv.adapter.onOutput(rec.l, lv.ctx); } catch (e) { console.error(`[adapter ${lv.chat.kind}] onOutput`, e); }
        } else if (rec.s === 'e' && typeof rec.l === 'string') {
          lv.stderr.push(rec.l);
          if (lv.stderr.length > 30) lv.stderr.shift();
        } else if (rec.s === 'x') {
          this.onExit(lv, { code: rec.code ?? null, error: rec.error });
          return;
        }
      }
      lv.saveState();
    }
  }

  private onExit(lv: Live, info: { code: number | null; lost?: boolean; error?: string; restart?: boolean }) {
    if (!lv.rt.running) return;
    if (!this.chats.has(lv.chat.id)) { lv.rt.running = false; return; }      // el chat ya se borró: no publicar nada ni recrear su carpeta
    const c = lv.chat;
    this.emitirSalida(lv, true);   // lo último que dejó la IA antes de cerrarse
    lv.rt.running = false;
    // el cierre ya ocurrió: el temporizador de 25 s NO puede sobrevivir y matar el proceso nuevo que se lance después (cambio de cuenta/modelo)
    if (lv.stopTimer) { clearTimeout(lv.stopTimer); lv.stopTimer = undefined; }
    lv.exited?.(); lv.stopping = undefined; lv.exited = undefined;
    const wasBusy = BUSY.includes(c.status);
    this.detach(lv);
    // murió nada más recibir un mensaje, sin llegar a empezarlo (p. ej. se estaba cerrando): relanzar y reenviarlo una vez
    const ls = lv.lastSend;
    const sinEmpezar = ls && !ls.retried && Date.now() - ls.at < 30_000 && lv.rt.messages[lv.rt.messages.length - 1]?.id === ls.msgId;
    if (wasBusy && sinEmpezar && !info.error) {
      ls!.retried = true;
      console.log(`[chats] ${c.id}: el proceso se cerró sin empezar el mensaje; se reenvía`);
      this.finishExit(lv, c);
      setTimeout(() => void this.resend(c, ls!), 300);
      return;
    }
    // libre y se cierra con error (p. ej. tras «límite de uso», que ya se ha enseñado): sin avisos de más
    if (!wasBusy && info.code && !info.lost) {
      console.log(`[chats] ${c.id}: proceso cerrado con código ${info.code} estando libre`);
      this.setStatus(lv, 'idle');
      this.finishExit(lv, c);
      return;
    }
    if (wasBusy || (info.code && info.code !== 0)) {
      const tail = lv.stderr.filter((l) => !/^\s*$/.test(l)).slice(-5).join('\n');
      const why = info.restart && wasBusy ? 'El turno se cortó al reiniciar el servicio (el proceso del chat ya no estaba).'
        : info.lost ? 'El proceso del chat se perdió.' : `El proceso del agente se cerró${info.code != null ? ` (código ${info.code})` : ''}.`;
      const text = [why, info.error, wasBusy ? 'El turno en curso no terminó.' : '', tail ? `\n\`\`\`\n${clip(tail, 1500)}\n\`\`\`` : ''].filter(Boolean).join(' ');
      this.applyEvent(lv, { type: 'message.upsert', message: { id: newId('e'), role: 'system', createdAt: Date.now(), parts: [{ type: 'error', text }] } });
      if (info.restart && wasBusy) this.ponerParada(lv, { kind: 'restart', text: 'Se cortó al reiniciar el servicio', detail: why });
      this.setStatus(lv, wasBusy || info.code ? 'error' : 'idle', why);
    } else {
      this.setStatus(lv, 'idle');
    }
    this.finishExit(lv, c);
    console.log(`[chats] cerrado ${c.id} (código ${info.code}${info.lost ? ', perdido' : ''})`);
  }

  /** compactar tras cerrarse el proceso: ya está todo consumido */
  private finishExit(lv: Live, c: StoredChat) {
    const dir = chatDir(c.id);
    // las shells en segundo plano mueren con el proceso del agente: que no se queden «en marcha» para siempre
    for (const m of lv.rt.messages.slice(-80)) {
      let cambia = false;
      for (const p of m.parts) {
        if (p.type !== 'tool' || p.shell?.state !== 'running') continue;
        p.shell = { ...p.shell, state: 'stopped', endedAt: Date.now(), summary: 'Se paró al cerrarse el proceso del chat' };
        p.status = 'done';
        cambia = true;
      }
      if (cambia) bus.publish({ type: 'message.upsert', chatId: c.id, message: m });
    }
    for (const f of ['out.jsonl', 'out.prev.jsonl', 'in.sock', 'runner.pid']) try { fs.unlinkSync(path.join(dir, f)); } catch {}
    lv.rt.offset = 0; lv.rt.ino = undefined;
    lv.rt.state = {};
    try { writeJsonAtomic(path.join(dir, 'state.json'), lv.rt); } catch (e) { console.warn('[chats] no se pudo guardar el estado al cerrar:', (e as Error).message); }
  }

  private async resend(c: StoredChat, ls: NonNullable<Live['lastSend']>) {
    try {
      const lv = await this.withLock(c, () => this.ensureRunning(c));
      const [text, , images, docs, uuid] = ls.args;
      lv.lastSend = { ...ls, at: Date.now(), retried: true };
      lv.adapter.sendUserMessage(text, lv.ctx, images, docs, uuid);
    } catch (e) { this.fail(c.id, e); }
  }

  async stop(id: string, porInactividad = false) {
    const lv = this.live.get(id);
    if (!lv || !lv.rt.running) return;
    // por inactividad: último vistazo, por si justo ahora ha llegado un mensaje
    if (porInactividad && (BUSY.includes(lv.chat.status) || this.sending.has(id) || Date.now() - (lv.chat.lastActivity ?? 0) < 60_000)) return;
    if (!lv.stopping) lv.stopping = new Promise<void>((r) => { lv.exited = r; });
    this.writeIn(lv, JSON.stringify({ __jc: 'close' }));
    if (lv.stopTimer) clearTimeout(lv.stopTimer);
    lv.stopTimer = setTimeout(async () => {
      lv.stopTimer = undefined;
      if (!lv.rt.running || !lv.stopping) return;   // ya cerró, o es un proceso nuevo que nadie ha mandado cerrar
      try { await tmux('kill-session', '-t', `=${tmuxName(id)}`); } catch {}
      await sleep(1500);
      await this.readOut(lv);
      if (lv.rt.running) this.onExit(lv, { code: null, lost: true });
    }, 25_000);
  }

  /** Cierra el proceso de un chat a petición (sin borrar el chat). Nunca corta un turno en curso. */
  async close(id: string) {
    const c = this.chats.get(id);
    if (c && BUSY.includes(c.status)) throw httpError(409, 'El chat está trabajando; espera a que termine');
    const lv = this.live.get(id);
    if (lv && lv.rt.running) { await this.stop(id); return; }
    // sesión tmux huérfana (sin registro vivo): se mata directamente
    try { await tmux('kill-session', '-t', `=${tmuxName(id)}`); } catch {}
  }

  private async idleSweep() {
    const limit = config.idleMin * 60_000;
    for (const lv of this.live.values()) {
      if (!lv.rt.running) continue;
      const c = lv.chat;
      if (c.pinned) continue;                // fijado por Pau: no se cierra nunca por inactividad
      if (BUSY.includes(c.status)) continue; // nunca cortar un turno en curso
      if ((lv.adapter.background?.(lv.ctx) ?? 0) > 0) continue; // ni subagentes trabajando en segundo plano
      if (this.sending.has(c.id)) continue;                     // ni un mensaje que se está enviando
      const last = c.lastActivity ?? c.updatedAt;
      if (Date.now() - last > limit) {
        console.log(`[chats] ${c.id} inactivo ${Math.round((Date.now() - last) / 60000)} min: cerrando`);
        await this.stop(c.id, true);
      }
    }
  }

  // ---------- eventos del adaptador ----------
  private setStatus(lv: Live, s: ChatStatus, detail?: string) {
    const c = lv.chat;
    c.lastActivity = Date.now();
    if (c.status === s && !detail) { this.touchActivity(c); return; }
    const antes = c.status;
    c.status = s;
    if (!BUSY.includes(antes) && BUSY.includes(s)) lv.turnoDesde = Date.now();
    // turno terminado (bien o con error): aviso al móvil; si se paró por algo (límite, API, subagente…), con el motivo corto
    if (BUSY.includes(antes) && (s === 'idle' || s === 'error') && !lv.stopping) {
      try {
        const p = c.stop && c.stop.at >= (lv.turnoDesde ?? 0) - 15_000 ? c.stop : undefined;
        const err = p ? p.text : s === 'error' ? (detail || 'Error') : '';
        if (err) console.log(`[aviso fin] ${c.id}: No terminó bien: ${err}`);
        // oculto: el aviso del móvil no enseña ni el título ni el texto
        if (c.hidden) avisarFin(c.id, 'Jarvis', err ? 'Un chat no terminó bien' : 'Un chat ha terminado', !err);
        else avisarFin(c.id, c.title || 'Chat', err ? `No terminó bien: ${err}` : (c.preview || 'Ha terminado.'), !err);
      } catch {}
    }
    // la alerta de «esperando permiso» se deduce del estado: al entrar o salir de él, la lista se entera
    if ((antes === 'waiting_permission') !== (s === 'waiting_permission')) bus.publish({ type: 'chat.upsert', chat: this.summary(c) });
    if (lv.switchTo && !BUSY.includes(s)) { const to = lv.switchTo; lv.switchTo = undefined; this.applyAccount(c, to); }
    if (!BUSY.includes(s) && this.rotarA.has(c.id)) setTimeout(() => this.hacerRotacion(c.id), 0);
    this.saveChats();
    bus.publish({ type: 'chat.status', chatId: c.id, status: s, ...(detail ? { detail } : {}) });
    this.touchActivity(c);
  }

  private applyEvent(lv: Live, ev: ChatEvent, propio = false) {
    const c = lv.chat;
    const msgs = lv.rt.messages;
    if (ev.type === 'message.upsert') {
      const m: Message = structuredClone(ev.message);
      const i = msgs.findIndex((x) => x.id === m.id);
      if (i < 0 && m.role === 'user' && !propio) {
        // el gestor ya emitió el mensaje del usuario: descartar duplicados del ADAPTADOR (el mensaje del propio gestor nunca se descarta:
        // si Pau manda «continúa» dos veces seguidas, las dos deben quedar en el historial)
        const t = m.parts.map((p) => (p.type === 'text' ? p.text : '')).join('');
        const dup = msgs.slice(-3).some((x) => x.role === 'user' && Date.now() - x.createdAt < 120_000 && x.parts.map((p) => (p.type === 'text' ? p.text : '')).join('') === t);
        if (dup) return;
      }
      // error nuevo en este mensaje (de cualquier adaptador): motivo de parada para la alerta de la lista
      const errs = (x?: Message) => (x?.parts ?? []).filter((p): p is Extract<Part, { type: 'error' }> => p.type === 'error');
      const nuevos = errs(m).slice(errs(i >= 0 ? msgs[i] : undefined).length);
      if (nuevos.length && !propio) {
        const mp = motivoParada(nuevos[nuevos.length - 1].text, { account: c.kind === 'claude' ? c.account : undefined });
        if (mp) this.ponerParada(lv, mp, false);
        if (mp?.kind === 'limit' && c.kind === 'claude') { anotarLimite(accountByName(c.account).name, nuevos[nuevos.length - 1].text); this.rotarSiToca(lv); }
      }
      if (i >= 0) msgs[i] = m; else msgs.push(m);
      c.updatedAt = Date.now();
      c.lastActivity = c.updatedAt;
      const pv = lastText(m);
      if (pv) c.preview = pv;
      this.saveChats();
      lv.saveState();
      bus.publish({ type: 'message.upsert', chatId: c.id, message: m });
      if (i < 0 || pv || nuevos.length) bus.publish({ type: 'chat.upsert', chat: this.summary(c) });
    } else if (ev.type === 'message.delta') {
      const m = msgs.find((x) => x.id === ev.messageId);
      const p = m?.parts[ev.partIndex] as any;
      if (p && p.type === 'tool') p.output = (p.output || '') + ev.text;
      else if (p && typeof p.text === 'string') p.text += ev.text;
      c.lastActivity = Date.now();
      lv.saveState();
      bus.publish({ type: 'message.delta', chatId: c.id, messageId: ev.messageId, partIndex: ev.partIndex, text: ev.text });
    } else if (ev.type === 'user.delivered') {
      const m = msgs.find((x) => x.id === ev.messageId);
      if (m?.queued) {
        delete m.queued;
        lv.saveState();
        bus.publish({ type: 'message.upsert', chatId: c.id, message: m });
      }
    } else if (ev.type === 'stop') {
      const mp = motivoParada(ev.text, { account: c.kind === 'claude' ? c.account : undefined, quien: ev.quien });
      if (mp) this.ponerParada(lv, mp);
      // el error de límite es la ÚNICA pista del 100 % de la ventana de 5 h en las cuentas con setup-token (ver limites.ts)
      if (mp?.kind === 'limit' && c.kind === 'claude') anotarLimite(accountByName(c.account).name, ev.text);
    } else if (ev.type === 'title') {
      // nombre propio del agente (Codex threadName, título de sesión ACP…): se respeta, pero nunca con la etiqueta del equipo
      const t = sinEtiquetaEquipo(ev.title || '');
      if (t && t !== c.title) {
        c.title = clip(t, 120);
        delete c.autoTitle;
        this.saveChats();
        bus.publish({ type: 'chat.upsert', chat: this.summary(c) });
      }
    }
  }

  fail(id: string, e: unknown) {
    console.error(`[chats] ${id}:`, e);
    const c = this.chats.get(id);
    if (!c) return;
    const lv = this.live.get(id) ?? this.attach(c, this.loadRuntime(id));
    if (!lv) return;
    this.applyEvent(lv, { type: 'message.upsert', message: { id: newId('e'), role: 'system', createdAt: Date.now(), parts: [{ type: 'error', text: `No se pudo enviar: ${(e as Error).message || e}` }] } });
    this.setStatus(lv, 'error', (e as Error).message);
  }

  // ---------- rotación automática de cuentas (rotacion.ts) ----------
  private rotarA = new Map<string, string>();      // chat → cuenta a la que pasar en cuanto acabe el turno
  private probadas = new Map<string, string[]>();  // chat → cuentas que ya se agotaron en este encargo de Pau
  private continuando = new Set<string>();         // el próximo send() es el «continúa» automático, no de Pau

  /** La cuenta del chat se quedó sin cupo: si la rotación está activa, apunta a qué cuenta pasar. */
  private rotarSiToca(lv: Live) {
    const c = lv.chat;
    if (c.kind !== 'claude' || !preferenciasRotacion().activa || this.rotarA.has(c.id)) return;
    const actual = accountByName(c.account).name;
    const ya = this.probadas.get(c.id) ?? [];
    if (!ya.includes(actual)) ya.push(actual);
    this.probadas.set(c.id, ya);
    const sig = siguienteCuenta(actual, ya);
    if (!sig) {
      console.log(`[rotación] ${c.id}: ${actual} sin cupo y no queda ninguna cuenta libre`);
      this.applyEvent(lv, { type: 'message.upsert', message: { id: newId('r'), role: 'system', createdAt: Date.now(), parts: [{ type: 'text', text: `La cuenta ${actual} se quedó sin cupo y no queda ninguna otra cuenta de Claude con cupo: el chat se queda parado.` }] } });
      return;
    }
    this.rotarA.set(c.id, sig);
    if (!BUSY.includes(c.status)) setTimeout(() => this.hacerRotacion(c.id), 0);
  }

  /** Pasa el chat a la cuenta apuntada y le dice que siga. */
  private hacerRotacion(id: string) {
    const to = this.rotarA.get(id);
    const c = this.chats.get(id);
    const lv = this.live.get(id);
    if (!to || !c) { this.rotarA.delete(id); return; }
    if (BUSY.includes(c.status)) return;            // aún en turno: se hará al acabar
    this.rotarA.delete(id);
    const de = accountByName(c.account).name;
    console.log(`[rotación] ${id}: ${de} sin cupo → ${to}`);
    if (lv) this.applyEvent(lv, { type: 'message.upsert', message: { id: newId('r'), role: 'system', createdAt: Date.now(), parts: [{ type: 'text', text: `↻ La cuenta ${de} se quedó sin cupo: el chat sigue solo con ${to}.` }] } });
    if (lv) lv.switchTo = undefined;
    this.applyAccount(c, `claude:${to}`);
    // tras cerrar el proceso de la cuenta vieja, se retoma en la nueva con un «continúa»
    setTimeout(() => {
      if (!this.chats.has(id)) return;
      this.continuando.add(id);
      this.send(id, 'Continúa exactamente donde lo dejaste: la cuenta anterior se quedó sin cupo y la conversación ha pasado a otra cuenta. No lo menciones.').catch((e) => { this.continuando.delete(id); this.fail(id, e); });
    }, 1500);
  }

  /** Apunta el motivo de parada del chat (la última gana) y, si `publicar`, avisa a la lista. */
  private ponerParada(lv: Live, p: Omit<ChatStop, 'at'>, publicar = true) {
    const c = lv.chat;
    c.stop = { ...p, at: Date.now() };
    console.log(`[paradas] ${c.id}: ${c.stop.text}`);
    this.saveChats();
    if (publicar) bus.publish({ type: 'chat.upsert', chat: this.summary(c) });
  }

  /**
   * Pau ha abierto el chat y lo está viendo: la alerta de la lista ya ha cumplido (el error sigue dentro del chat).
   * La de «esperando permiso» no se borra así: sale mientras el permiso siga pendiente.
   */
  visto(id: string) {
    const c = this.chats.get(id);
    if (!c?.stop) return;
    c.stop = undefined;
    this.saveChats();
    bus.publish({ type: 'chat.upsert', chat: this.summary(c) });
  }

  /** Para pruebas / diagnóstico */
  debug(id: string) {
    const lv = this.live.get(id);
    return { chat: this.chats.get(id), running: lv?.rt.running ?? false, offset: lv?.rt.offset, stderr: lv?.stderr, state: lv?.rt.state };
  }
}

export function httpError(status: number, message: string): Error & { status: number } {
  return Object.assign(new Error(message), { status });
}

function shq(s: string) { return `'${s.replace(/'/g, `'\\''`)}'`; }

export const chats = new ChatManager();
