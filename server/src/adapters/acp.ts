// Cliente ACP (Agent Client Protocol, JSON-RPC 2.0 por stdio, una línea por mensaje) compartido por
// los adaptadores de OpenCode (`opencode acp`) y Jarvis (`jarvis-acp`, puente a OpenClaw).
//
// Es PURO respecto al núcleo: solo traduce líneas del CLI a eventos (`ctx.emit/setStatus/setNativeId`)
// y escribe peticiones con `ctx.write`. Todo su estado vive en `ctx.state` (JSON serializable: el
// núcleo lo guarda en disco y lo restaura tras reiniciar el backend). Los temporizadores van en un
// Map del módulo (no se persisten; si el backend se reinicia simplemente se pierden).
//
// Protocolo usado (ACP v1):
//   → initialize {protocolVersion:1, clientCapabilities:{fs:{…false}, terminal:false}}
//   → session/new {cwd, mcpServers:[]}  |  session/load {sessionId, cwd, mcpServers:[]} (retomar)
//   → session/set_config_option {sessionId, configId:'model', value}  (fallback session/set_model)
//   → session/prompt {sessionId, prompt:[{type:'text', text}]}  ← {stopReason}
//   → session/cancel {sessionId} (notificación)
//   ← session/update {update:{sessionUpdate: agent_message_chunk | agent_thought_chunk | tool_call |
//        tool_call_update | plan | session_info_update | …}}
//   ← session/request_permission {toolCall, options:[{optionId, kind}]}  → parte 'permission'
//     → respuesta {outcome:{outcome:'selected', optionId}} | {outcome:{outcome:'cancelled'}}
//   ← fs/* y terminal/*: no los anunciamos; si llegan, se responde error JSON-RPC.
import type { AdapterCtx, AgentAdapter, AgentKind, AgentTarget, ChatRecord, LaunchSpec, Message, MsgMetrics, Part } from '../../../shared/types.ts';
import { clockMs, metricas, newClock, tick, type GenClock } from './metricas.ts';
import { SIN_PERMISOS } from '../permisos.ts';

// ---------------------------------------------------------------- utilidades comunes (también para codex.ts)

export function clip(s: string, n: number): string {
  if (!s) return '';
  return s.length > n ? s.slice(0, n - 1) + '…' : s;
}

export function baseName(p: unknown): string {
  if (typeof p !== 'string' || !p) return '';
  const s = p.replace(/\/+$/, '');
  return s.slice(s.lastIndexOf('/') + 1) || s;
}

/** Quita el envoltorio `/bin/bash -lc '…'` que ponen Codex y otros. */
export function cleanCommand(cmd: unknown): string {
  let s = Array.isArray(cmd) ? cmd.join(' ') : String(cmd ?? '');
  const m = s.match(/^(?:\/(?:usr\/)?bin\/)?(?:ba|z)?sh\s+-l?c\s+(['"])([\s\S]*)\1\s*$/);
  if (m) s = m[2].replace(/'\\''/g, "'");
  return s.trim();
}

export function codeSpan(s: string): string {
  const one = clip(s.replace(/\s*\n\s*/g, ' ⏎ '), 70);
  return one.includes('`') ? `«${one}»` : `\`${one}\``;
}

function hostOf(u: unknown): string {
  try { return new URL(String(u)).host || String(u); } catch { return clip(String(u ?? ''), 50); }
}

/**
 * Título legible en español para una herramienta. `kind` sigue la taxonomía de ACP
 * (read, edit, delete, move, search, execute, think, fetch, other); `name` es el nombre de la
 * herramienta si se conoce (bash, read, write, edit, glob, grep, webfetch, websearch, todowrite…).
 */
export function toolTitle(kind: string | undefined, name: string | undefined, input: any, fallback?: string): string {
  const i = input && typeof input === 'object' ? input : {};
  const n = (name || '').toLowerCase();
  const file = i.filePath ?? i.file_path ?? i.path ?? i.file ?? i.filename ?? i.notebook_path;
  const cmd = i.command ?? i.cmd;
  if (n === 'bash' || n === 'shell' || n === 'exec' || kind === 'execute' || (cmd && !kind)) {
    if (cmd) return `Ejecutó ${codeSpan(cleanCommand(cmd))}`;
    return 'Ejecutó un comando';
  }
  if (n === 'write' || n === 'create') return file ? `Escribió ${baseName(file)}` : 'Escribió un archivo';
  if (n === 'todowrite' || n === 'todoread' || n === 'todo') return 'Actualizó la lista de tareas';
  if (n === 'websearch' || n === 'web_search') return i.query ? `Buscó en la web «${clip(String(i.query), 60)}»` : 'Buscó en la web';
  if (n === 'webfetch' || n === 'fetch' || kind === 'fetch') return i.url ? `Consultó ${hostOf(i.url)}` : 'Consultó una web';
  if (n === 'task' || n === 'agent') return i.description ? `Delegó: ${clip(String(i.description), 60)}` : 'Delegó en un subagente';
  if (n === 'list' || n === 'ls') return `Listó ${baseName(file) || 'la carpeta'}`;
  if (n === 'glob') return i.pattern ? `Buscó archivos ${codeSpan(String(i.pattern))}` : 'Buscó archivos';
  if (n === 'grep') return i.pattern ? `Buscó «${clip(String(i.pattern), 50)}»` : 'Buscó en el código';
  switch (kind) {
    case 'read': return file ? `Leyó ${baseName(file)}` : fallbackTitle('Leyó', fallback);
    case 'edit': return file ? `Editó ${baseName(file)}` : fallbackTitle('Editó', fallback);
    case 'delete': return file ? `Borró ${baseName(file)}` : fallbackTitle('Borró', fallback);
    case 'move': return file ? `Movió ${baseName(file)}` : fallbackTitle('Movió', fallback);
    case 'search': {
      const q = i.pattern ?? i.query ?? i.regex;
      return q ? `Buscó «${clip(String(q), 50)}»` : fallbackTitle('Buscó', fallback);
    }
    case 'think': return 'Pensó';
  }
  if (n === 'read' || n === 'view') return file ? `Leyó ${baseName(file)}` : 'Leyó un archivo';
  if (n === 'edit' || n === 'patch' || n === 'multiedit') return file ? `Editó ${baseName(file)}` : 'Editó archivos';
  return fallback ? `Usó ${clip(fallback, 60)}` : name ? `Usó ${name}` : 'Usó una herramienta';
}

function fallbackTitle(verb: string, t?: string): string {
  return t ? `${verb} ${clip(t, 60)}` : `${verb} algo`;
}

export function newMsgId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

/** Turno del asistente en construcción (serializable). */
export interface TurnState {
  id: string;
  createdAt: number;
  parts: Part[];
  /** clave → índice de parte (toolCallId, itemId, 'plan', …) */
  keys: Record<string, number>;
  /** tipo de la última parte de texto que se está alargando ('text' | 'thinking'), o '' */
  open: string;
  /** clave de la parte abierta (p. ej. messageId de ACP / itemId de Codex) */
  openKey?: string;
  /** metadatos por herramienta (kind/título crudo/estado ACP) para reconstruir en las actualizaciones */
  meta?: Record<string, { kind?: string; rawTitle?: string; status?: string; name?: string }>;
  /** reloj de generación (tok/s) y tokens de salida reales si el agente los da */
  gen?: GenClock;
  outTok?: number;
  metrics?: MsgMetrics;
  /** solo cuenta el tiempo del texto visible (Codex: su razonamiento no llega entero, solo un resumen) */
  soloTexto?: boolean;
}

export function newTurn(): TurnState {
  return { id: newMsgId('a'), createdAt: Date.now(), parts: [], keys: {}, open: '' };
}

export function turnMessage(t: TurnState): Message {
  return { id: t.id, role: 'assistant', createdAt: t.createdAt, parts: t.parts, ...(t.metrics ? { metrics: t.metrics } : {}) };
}

export function upsertTurn(ctx: AdapterCtx, t: TurnState): void {
  if (t.parts.length) ctx.emit({ type: 'message.upsert', message: turnMessage(t) });
}

/** Añade texto en streaming: alarga la parte abierta (message.delta) o crea una nueva (message.upsert). */
export function streamText(ctx: AdapterCtx, t: TurnState, kind: 'text' | 'thinking', chunk: string, key = ''): void {
  if (!chunk) return;
  if (!(t.soloTexto && kind === 'thinking')) tick((t.gen ??= newClock()), chunk.length);
  const last = t.parts.length - 1;
  if (t.open === kind && last >= 0 && t.parts[last].type === kind && (t.openKey ?? '') === key) {
    (t.parts[last] as { text: string }).text += chunk;
    ctx.emit({ type: 'message.delta', messageId: t.id, partIndex: last, text: chunk });
    return;
  }
  t.parts.push({ type: kind, text: chunk });
  t.open = kind;
  t.openKey = key;
  if (key) t.keys[`${kind}:${key}`] = t.parts.length - 1;
  upsertTurn(ctx, t);
}

/** Al acabar el turno: calcula su velocidad (tok/s). `outTok` = tokens de salida reales si se conocen. */
export function cerrarMetricas(t: TurnState, outTok?: number): void {
  const g = t.gen;
  if (!g) return;
  const m = metricas(outTok ?? t.outTok, clockMs(g), g.chars, Date.now() - t.createdAt);
  if (m) t.metrics = m;
}

export function pushPart(ctx: AdapterCtx, t: TurnState, p: Part, key?: string): number {
  t.parts.push(p);
  t.open = '';
  t.openKey = undefined;
  const idx = t.parts.length - 1;
  if (key) t.keys[key] = idx;
  upsertTurn(ctx, t);
  return idx;
}

export function systemError(ctx: AdapterCtx, text: string): void {
  ctx.emit({ type: 'message.upsert', message: { id: newMsgId('e'), role: 'system', createdAt: Date.now(), parts: [{ type: 'error', text }] } });
}

export function toolOutputText(v: unknown, max = 6000): string | undefined {
  if (v == null) return undefined;
  if (typeof v === 'string') return clip(v, max);
  try { return clip(JSON.stringify(v, null, 2), max); } catch { return undefined; }
}

// ---------------------------------------------------------------- temporizadores (no persistibles)

const timers = new Map<string, ReturnType<typeof setTimeout>>();
export function setTimer(key: string, ms: number, fn: () => void): void {
  clearTimer(key);
  const t = setTimeout(() => { timers.delete(key); fn(); }, ms);
  (t as any).unref?.();
  timers.set(key, t);
}
export function clearTimer(key: string): void {
  const t = timers.get(key);
  if (t) { clearTimeout(t); timers.delete(key); }
}

// ---------------------------------------------------------------- adaptador ACP genérico

export interface AcpOptions {
  kind: Extract<AgentKind, 'opencode' | 'jarvis'>;
  /** Nombre para los mensajes de error («OpenCode», «Jarvis»). */
  name: string;
  listTargets(): Promise<AgentTarget[]>;
  command(chat: ChatRecord): LaunchSpec;
  /** 'load': retoma con session/load si hay nativeId; 'new': siempre session/new (Jarvis: sesión fija). */
  resume: 'load' | 'new';
  /** Modelo deseado para el chat (valor del configOption 'model'); undefined = no tocar. */
  desiredModel?(chat: ChatRecord): string | undefined;
  /** ¿Emitir los títulos de session_info_update? */
  titles: boolean;
  /** ms máx. para initialize + session/new|load antes de dar error amable. */
  handshakeTimeoutMs: number;
  /** Error amable a partir del mensaje crudo. `phase` = 'handshake' | 'prompt'. */
  friendlyError(raw: string, phase: 'handshake' | 'prompt', chat: ChatRecord): Promise<string> | string;
  /**
   * Opcional: se llama al mandar un prompt; si devuelve una promesa que resuelve a un texto, el chat pasa a
   * 'waking_model' con ese detalle hasta que llegue la primera salida. (OpenCode: despertar la IA local.)
   */
  wakeCheck?(chat: ChatRecord): Promise<string | null>;
  /** Opcional: ¿merece la pena reintentar el prompt tras este error (modelo despertando)? → promesa que resuelve cuando está listo. */
  retryAfter?(raw: string, chat: ChatRecord): Promise<boolean> | null;
  /** Texto que se antepone al PRIMER prompt de cada sesión nueva (p. ej. «respondes en una app móvil»). */
  preamble?: string;
  /** el agente admite session/fork: /btw se pregunta en una copia de la sesión que luego se cierra */
  fork?: boolean;
}

interface QItem { text: string; id?: string }
const qItem = (x: QItem | string): QItem => (typeof x === 'string' ? { text: x } : x);
// /btw y otras llamadas que esperan respuesta: fuera del estado serializable
const waiters = new Map<string, { resolve: (r: any) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }>();
const sides = new Map<string, { text: string }>();

interface Pending { m: string; v?: string }
interface PermReq { rpcId: number | string; options: { optionId: string; kind: string; name?: string }[]; idx: number; turnId: string }
interface AcpState {
  nid?: number;
  pend?: Record<string, Pending>;
  phase?: 'init' | 'session' | 'config' | 'ready' | 'failed';
  inited?: boolean;
  sid?: string;
  model?: string;
  setModelMethod?: 'set_config_option' | 'set_model';
  q?: (QItem | string)[];
  busy?: boolean;
  loading?: boolean;
  fresh?: boolean; // sesión nueva sin preámbulo enviado aún
  promptId?: number;
  turn?: TurnState;
  lastPrompt?: string;
  retried?: boolean;
  perms?: Record<string, PermReq>;
}

function S(ctx: AdapterCtx): AcpState {
  return ctx.state as AcpState;
}

export function createAcpAdapter(o: AcpOptions): AgentAdapter {
  const send = (ctx: AdapterCtx, msg: Record<string, unknown>) => ctx.write(JSON.stringify({ jsonrpc: '2.0', ...msg }));

  const request = (ctx: AdapterCtx, method: string, params: unknown, v?: string): number => {
    const st = S(ctx);
    const id = (st.nid = (st.nid ?? Math.floor(Date.now() % 1e6) * 10) + 1);
    (st.pend ??= {})[String(id)] = { m: method, v };
    send(ctx, { id, method, params });
    return id;
  };

  const tkey = (ctx: AdapterCtx) => `acp:${ctx.chatId}`;

  const startHandshake = (ctx: AdapterCtx) => {
    const st = S(ctx);
    if (st.inited) openSession(ctx);
    else {
      st.phase = 'init';
      request(ctx, 'initialize', {
      protocolVersion: 1,
      clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
        clientInfo: { name: 'jarvis-chats', title: 'Jarvis Chats', version: '0.1.0' },
      });
    }
    setTimer(tkey(ctx) + ':hs', o.handshakeTimeoutMs, () => {
      const s2 = S(ctx);
      if (s2.phase === 'init' || s2.phase === 'session') void handshakeFailed(ctx, 'timeout');
    });
  };

  const handshakeFailed = async (ctx: AdapterCtx, raw: string) => {
    const st = S(ctx);
    clearTimer(tkey(ctx) + ':hs');
    st.phase = 'failed';
    const hadQueue = (st.q?.length ?? 0) > 0;
    st.q = [];
    const text = await o.friendlyError(raw, 'handshake', ctx.chat);
    systemError(ctx, text);
    ctx.setStatus(hadQueue ? 'error' : 'idle', clip(text, 200));
  };

  const openSession = (ctx: AdapterCtx) => {
    const st = S(ctx);
    st.phase = 'session';
    const nid = ctx.chat.nativeId;
    if (o.resume === 'load' && nid) {
      st.loading = true;
      request(ctx, 'session/load', { sessionId: nid, cwd: ctx.chat.cwd, mcpServers: [] }, nid);
    } else {
      request(ctx, 'session/new', { cwd: ctx.chat.cwd, mcpServers: [] });
    }
  };

  const configureThenFlush = (ctx: AdapterCtx) => {
    const st = S(ctx);
    const want = o.desiredModel?.(ctx.chat);
    if (want && want !== st.model) {
      st.phase = 'config';
      if (st.setModelMethod === 'set_model') request(ctx, 'session/set_model', { sessionId: st.sid, modelId: want }, want);
      else request(ctx, 'session/set_config_option', { sessionId: st.sid, configId: 'model', value: want }, want);
      return;
    }
    st.phase = 'ready';
    flush(ctx);
  };

  const flush = (ctx: AdapterCtx) => {
    const st = S(ctx);
    if (st.phase !== 'ready' || st.busy || !st.q?.length) return;
    // ¿cambió el modelo del chat mientras vivía el proceso? aplicarlo antes del prompt
    const want = o.desiredModel?.(ctx.chat);
    if (want && want !== st.model) { configureThenFlush(ctx); return; }
    const it = qItem(st.q.shift()!);
    sendPrompt(ctx, it.text);
    // como en la terminal de estos agentes: lo escrito con un turno en marcha se manda al acabar, en el turno siguiente
    if (it.id) ctx.emit({ type: 'user.delivered', messageId: it.id });
  };

  const call = (ctx: AdapterCtx, method: string, params: unknown, timeoutMs: number): Promise<any> => {
    const id = request(ctx, method, params);
    const key = `${ctx.chatId}:${id}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { waiters.delete(key); reject(new Error(`${o.name} no ha respondido a tiempo`)); }, timeoutMs);
      waiters.set(key, { resolve, reject, timer });
    });
  };

  const sendPrompt = (ctx: AdapterCtx, text: string) => {
    const st = S(ctx);
    st.busy = true;
    st.lastPrompt = text;
    st.retried = false;
    st.turn = newTurn();
    let body = text;
    if (st.fresh && o.preamble) body = `${o.preamble}\n\n${text}`;
    st.fresh = false;
    st.promptId = request(ctx, 'session/prompt', { sessionId: st.sid, prompt: [{ type: 'text', text: body }] });
    ctx.setStatus('running');
    if (o.wakeCheck) {
      const turnId = st.turn.id;
      o.wakeCheck(ctx.chat).then((detail) => {
        const s2 = S(ctx);
        if (detail && s2.busy && s2.turn?.id === turnId && !s2.turn.parts.length) ctx.setStatus('waking_model', detail);
      }).catch(() => {});
    }
  };

  const gotOutput = (ctx: AdapterCtx) => {
    // primera salida del modelo tras «despertando»: volver a 'running'
    const st = S(ctx);
    if (st.turn && !st.turn.parts.length && !Object.keys(st.perms ?? {}).length) ctx.setStatus('running');
  };

  const finishTurn = (ctx: AdapterCtx, extra?: Part) => {
    const st = S(ctx);
    const t = st.turn;
    if (t) {
      if (extra) t.parts.push(extra);
      // permisos que quedaron pendientes (cancelación): marcarlos denegados
      for (const p of t.parts) if (p.type === 'permission' && p.status === 'pending') p.status = 'denied';
      for (const p of t.parts) if (p.type === 'tool' && p.status === 'running') p.status = 'done';
      cerrarMetricas(t);
      upsertTurn(ctx, t);
    } else if (extra) {
      ctx.emit({ type: 'message.upsert', message: { id: newMsgId('a'), role: 'assistant', createdAt: Date.now(), parts: [extra] } });
    }
    st.turn = undefined;
    st.busy = false;
    st.promptId = undefined;
    st.perms = {};
    if (st.q?.length) flush(ctx);
    else ctx.setStatus(extra?.type === 'error' ? 'error' : 'idle', extra?.type === 'error' ? clip(extra.text, 200) : undefined);
  };

  // ------------------------------------------------ session/update
  const onUpdate = (ctx: AdapterCtx, u: any) => {
    const st = S(ctx);
    if (!u || typeof u !== 'object') return;
    const kind = u.sessionUpdate;
    if (kind === 'session_info_update') {
      if (o.titles && typeof u.title === 'string' && u.title.trim()) ctx.emit({ type: 'title', title: u.title.trim() });
      return;
    }
    if (kind === 'config_option_update' || kind === 'current_mode_update') {
      const m = Array.isArray(u.configOptions) ? u.configOptions.find((c: any) => c?.id === 'model' || c?.category === 'model') : null;
      if (m?.currentValue) st.model = m.currentValue;
      return;
    }
    if (st.loading) return; // reproducción del historial en session/load: ya lo tenemos
    if (kind === 'available_commands_update' || kind === 'usage_update' || kind === 'user_message_chunk') return;
    // salida fuera de un prompt nuestro (p. ej. Jarvis recibe algo de otro canal): agrupar en un turno suelto
    if (!st.turn) st.turn = newTurn();
    const t = st.turn;
    if (!st.busy) {
      // salida suelta (sin prompt nuestro): cerrar el turno tras 4 s de silencio
      setTimer(tkey(ctx) + ':loose', 4000, () => { const s2 = S(ctx); if (!s2.busy && s2.turn) { upsertTurn(ctx, s2.turn); s2.turn = undefined; } });
    }
    switch (kind) {
      case 'agent_message_chunk':
      case 'agent_thought_chunk': {
        const c = u.content;
        const txt = c?.type === 'text' ? c.text : typeof c?.text === 'string' ? c.text : '';
        if (!txt) return;
        gotOutput(ctx);
        streamText(ctx, t, kind === 'agent_message_chunk' ? 'text' : 'thinking', txt, u.messageId ?? '');
        return;
      }
      case 'tool_call': {
        gotOutput(ctx);
        const id = String(u.toolCallId ?? newMsgId('t'));
        const idx = t.keys[`tool:${id}`];
        const part = buildToolPart(t, id, u, idx != null ? (t.parts[idx] as any) : undefined);
        if (idx != null) { t.parts[idx] = part; upsertTurn(ctx, t); } else pushPart(ctx, t, part, `tool:${id}`);
        return;
      }
      case 'tool_call_update': {
        const id = String(u.toolCallId ?? '');
        const idx = t.keys[`tool:${id}`];
        const prev = idx != null ? (t.parts[idx] as any) : undefined;
        const part = buildToolPart(t, id, u, prev);
        if (idx != null) { t.parts[idx] = part; upsertTurn(ctx, t); } else pushPart(ctx, t, part, `tool:${id}`);
        return;
      }
      case 'plan': {
        const entries: any[] = Array.isArray(u.entries) ? u.entries : [];
        const mark = (s: string) => (s === 'completed' ? '[x]' : s === 'in_progress' ? '[~]' : '[ ]');
        const out = entries.map((e) => `- ${mark(e.status)} ${e.content ?? ''}`).join('\n');
        const part: Part = { type: 'tool', toolId: 'plan', name: 'plan', title: 'Actualizó el plan', input: { entries }, output: out, status: 'done' };
        const idx = t.keys.plan;
        if (idx != null) { t.parts[idx] = part; upsertTurn(ctx, t); } else pushPart(ctx, t, part, 'plan');
        return;
      }
    }
  };

  const buildToolPart = (t: TurnState, id: string, u: any, prev?: any): Part => {
    const meta = ((t.meta ??= {})[id] ??= {});
    const input = u.rawInput !== undefined && u.rawInput !== null && !(typeof u.rawInput === 'object' && !Object.keys(u.rawInput).length) ? u.rawInput : prev?.input ?? {};
    const name = String(u._meta?.toolName ?? u._meta?.tool ?? meta.name ?? (typeof u.title === 'string' && /^[a-z_]+$/.test(u.title) ? u.title : '') ?? '');
    const kind = u.kind ?? meta.kind;
    const rawTitle = typeof u.title === 'string' && u.title && !/^[a-z_]+$/.test(u.title) ? u.title : meta.rawTitle;
    const locPath = Array.isArray(u.locations) && u.locations[0]?.path;
    const inp = locPath && kind !== 'execute' && name !== 'bash' && input && typeof input === 'object' && !('path' in input) && !('filePath' in input) && !('filepath' in input) ? { ...input, path: locPath } : input;
    let output: string | undefined = prev?.output;
    let diff: string | undefined;
    if (Array.isArray(u.content) && u.content.length) {
      const texts: string[] = [];
      for (const c of u.content) {
        if (c?.type === 'content' && c.content?.type === 'text') texts.push(c.content.text);
        else if (c?.type === 'diff') diff = simpleDiff(c.path, c.oldText, c.newText);
        else if (c?.type === 'terminal') texts.push(`(terminal ${c.terminalId})`);
      }
      if (texts.length) output = clip(texts.join('\n'), 6000);
    }
    if (u.rawOutput != null && output === undefined) {
      const ro = u.rawOutput;
      output = toolOutputText(typeof ro === 'object' && ro && 'output' in ro ? ro.output : ro);
    }
    if (diff) output = output ? `${output}\n\n${diff}` : diff;
    const st = u.status ?? meta.status ?? 'pending';
    Object.assign(meta, { kind, rawTitle, status: st, name: name || undefined });
    const status: 'running' | 'done' | 'error' = st === 'completed' ? 'done' : st === 'failed' ? 'error' : 'running';
    const part: any = {
      type: 'tool', toolId: id, name: name || kind || 'tool',
      title: toolTitle(kind, name, inp, rawTitle),
      input: inp, status,
    };
    if (output !== undefined) part.output = output;
    return part;
  };

  // ------------------------------------------------ peticiones del agente
  const onAgentRequest = (ctx: AdapterCtx, msg: any) => {
    const st = S(ctx);
    if (msg.method === 'session/request_permission' && SIN_PERMISOS) {
      // JC_PERMISOS=nunca: se aprueba sola (permitir siempre si lo ofrece), sin tarjeta.
      const opts: any[] = Array.isArray(msg.params?.options) ? msg.params.options : [];
      const opt = opts.find((o) => o?.kind === 'allow_always') ?? opts.find((o) => o?.kind === 'allow_once');
      send(ctx, { id: msg.id, result: opt ? { outcome: { outcome: 'selected', optionId: opt.optionId } } : { outcome: { outcome: 'cancelled' } } });
      return;
    }
    if (msg.method === 'session/request_permission') {
      const p = msg.params ?? {};
      const tc = p.toolCall ?? {};
      if (!st.turn) st.turn = newTurn();
      const t = st.turn;
      const reqId = `perm-${msg.id}`;
      // reflejar la herramienta (si no estaba) para tener su título
      const tid = String(tc.toolCallId ?? '');
      let toolPart: any = tid && t.keys[`tool:${tid}`] != null ? t.parts[t.keys[`tool:${tid}`]] : undefined;
      if (!toolPart) toolPart = buildToolPart(t, tid || reqId, { ...tc, status: tc.status ?? 'pending' });
      let diff: string | undefined;
      if (Array.isArray(tc.content)) for (const c of tc.content) if (c?.type === 'diff') diff = simpleDiff(c.path, c.oldText, c.newText);
      const inp = toolPart.input ?? {};
      const detail = typeof inp === 'object' && inp ? (inp.command ? cleanCommand(inp.command) : inp.filePath ?? inp.path ?? (Object.keys(inp).length ? clip(JSON.stringify(inp), 600) : undefined)) : undefined;
      const part: Part = {
        type: 'permission', requestId: reqId, tool: toolPart.name || 'herramienta',
        title: permTitle(toolPart.title), status: 'pending',
        ...(detail ? { detail: String(detail) } : {}), ...(diff ? { diff } : {}),
      };
      const idx = pushPart(ctx, t, part, `perm:${reqId}`);
      (st.perms ??= {})[reqId] = { rpcId: msg.id, options: Array.isArray(p.options) ? p.options : [], idx, turnId: t.id };
      ctx.setStatus('waiting_permission', part.title);
      return;
    }
    // fs/*, terminal/* u otros: no los hemos anunciado
    send(ctx, { id: msg.id, error: { code: -32601, message: `Método no soportado por Jarvis Chats: ${msg.method}` } });
  };

  // ------------------------------------------------ respuestas a nuestras peticiones
  const onResponse = async (ctx: AdapterCtx, msg: any) => {
    const wk = `${ctx.chatId}:${String(msg.id)}`;
    const w = waiters.get(wk);
    if (w) {
      waiters.delete(wk); clearTimeout(w.timer);
      delete S(ctx).pend?.[String(msg.id)];
      if (msg.error) w.reject(new Error(String(msg.error.message ?? JSON.stringify(msg.error)))); else w.resolve(msg.result ?? {});
      return;
    }
    const st = S(ctx);
    const key = String(msg.id);
    const p = st.pend?.[key];
    if (!p) return;
    delete st.pend![key];
    const err = msg.error ? String(msg.error.message ?? JSON.stringify(msg.error)) + (msg.error.data?.details ? `: ${msg.error.data.details}` : '') : null;
    switch (p.m) {
      case 'initialize':
        if (err) return handshakeFailed(ctx, err);
        st.inited = true;
        openSession(ctx);
        return;
      case 'session/new':
      case 'session/load': {
        if (err) {
          if (p.m === 'session/load') {
            // no se pudo retomar: sesión nueva y avisar
            st.loading = false;
            systemError(ctx, `No se pudo retomar la sesión anterior de ${o.name} (${clip(err, 160)}). Empiezo una nueva.`);
            request(ctx, 'session/new', { cwd: ctx.chat.cwd, mcpServers: [] });
            return;
          }
          return handshakeFailed(ctx, err);
        }
        clearTimer(tkey(ctx) + ':hs');
        st.loading = false;
        const r = msg.result ?? {};
        st.sid = p.m === 'session/load' ? p.v : r.sessionId;
        st.fresh = p.m === 'session/new';
        const m = Array.isArray(r.configOptions) ? r.configOptions.find((c: any) => c?.id === 'model' || c?.category === 'model') : null;
        st.model = m?.currentValue ?? r.models?.currentModelId ?? st.model;
        if (!m && r.models) st.setModelMethod = 'set_model';
        if (st.sid) ctx.setNativeId(st.sid);
        configureThenFlush(ctx);
        return;
      }
      case 'session/set_config_option':
      case 'session/set_model':
        if (err) {
          if (p.m === 'session/set_config_option' && /not found|unknown|-32601/i.test(err + (msg.error?.code ?? ''))) {
            st.setModelMethod = 'set_model';
            request(ctx, 'session/set_model', { sessionId: st.sid, modelId: p.v }, p.v);
            return;
          }
          systemError(ctx, `No se pudo cambiar el modelo a ${p.v}: ${clip(err, 200)}`);
          st.model = p.v; // no reintentar en bucle
        } else {
          st.model = p.v;
        }
        st.phase = 'ready';
        flush(ctx);
        return;
      case 'session/prompt': {
        if (String(st.promptId) !== key) return;
        if (err) {
          const again = !st.retried && o.retryAfter ? o.retryAfter(err, ctx.chat) : null;
          if (again && st.lastPrompt) {
            st.retried = true;
            ctx.setStatus('waking_model', 'Despertando el modelo…');
            const ok = await again.catch(() => false);
            const s2 = S(ctx);
            if (ok && s2.busy && s2.lastPrompt) {
              s2.promptId = request(ctx, 'session/prompt', { sessionId: s2.sid, prompt: [{ type: 'text', text: s2.lastPrompt }] });
              ctx.setStatus('running');
              return;
            }
          }
          const text = await o.friendlyError(err, 'prompt', ctx.chat);
          finishTurn(ctx, { type: 'error', text });
          return;
        }
        const reason = msg.result?.stopReason;
        // tokens reales (OpenCode): solo los del ÚLTIMO paso del modelo, y lo que piensa va aparte. Si lo recibido por
        // streaming es claramente más (hubo varios pasos con herramientas), mejor la estimación por caracteres.
        const u = msg.result?.usage;
        if (st.turn && u && typeof u.outputTokens === 'number') {
          const real = u.outputTokens + (typeof u.thoughtTokens === 'number' ? u.thoughtTokens : 0);
          const est = (st.turn.gen?.chars ?? 0) / 3.6;
          if (real > 0 && est <= real * 1.5) st.turn.outTok = real;
        }
        const extra: Part | undefined =
          reason === 'max_tokens' ? { type: 'error', text: 'La respuesta se cortó: se alcanzó el límite de tokens del modelo.' }
            : reason === 'refusal' ? { type: 'error', text: 'El modelo se ha negado a responder.' }
              : reason === 'max_turn_requests' ? { type: 'error', text: 'Se alcanzó el máximo de pasos del agente en este turno.' }
                : undefined;
        finishTurn(ctx, extra);
        return;
      }
    }
  };

  const adapter: AgentAdapter = {
    kind: o.kind,
    listTargets: o.listTargets,
    command: o.command,

    onStart(ctx) {
      const st = S(ctx);
      st.q = st.q ?? [];
      startHandshake(ctx);
    },

    onOutput(line, ctx) {
      const s = line.trim();
      if (!s || s[0] !== '{') return;
      let msg: any;
      try { msg = JSON.parse(s); } catch { return; }
      const side = msg.params?.sessionId ? sides.get(msg.params.sessionId) : undefined;
      if (side) {
        // copia de /btw: solo interesa el texto; nada de permisos ni herramientas
        if (msg.method && msg.id !== undefined && msg.id !== null) {
          send(ctx, { id: msg.id, result: { outcome: { outcome: 'cancelled' } } });
        } else if (msg.method === 'session/update' && msg.params.update?.sessionUpdate === 'agent_message_chunk') {
          const c = msg.params.update.content;
          if (c?.type === 'text' && typeof c.text === 'string') side.text += c.text;
        }
        return;
      }
      if (msg.method && msg.id !== undefined && msg.id !== null) return onAgentRequest(ctx, msg);
      if (msg.method === 'session/update') return onUpdate(ctx, msg.params?.update);
      if (msg.method) return; // otras notificaciones
      if (msg.id !== undefined) void onResponse(ctx, msg);
    },

    sendUserMessage(text, ctx, _images, _docs, uuid) {
      const st = S(ctx);
      (st.q ??= []).push({ text, ...(uuid ? { id: uuid } : {}) });
      if (!st.phase) {
        // proceso vivo pero estado perdido (no debería pasar: el núcleo persiste state). Re-handshake.
        startHandshake(ctx);
        ctx.setStatus('running');
        return;
      }
      if (st.phase === 'failed') { startHandshake(ctx); ctx.setStatus('running'); return; }
      if (st.phase !== 'ready' || st.busy) { if (!st.busy) ctx.setStatus('running'); return; }
      flush(ctx);
    },

    respondPermission(requestId, decision, ctx) {
      const st = S(ctx);
      const pr = st.perms?.[requestId];
      if (!pr) return;
      const pick = (...kinds: string[]) => { for (const k of kinds) { const x = pr.options.find((op) => op.kind === k); if (x) return x; } return undefined; };
      const opt = decision === 'allow' ? pick('allow_once', 'allow_always')
        : decision === 'allow_always' ? pick('allow_always', 'allow_once')
          : pick('reject_once', 'reject_always');
      send(ctx, { id: pr.rpcId, result: opt ? { outcome: { outcome: 'selected', optionId: opt.optionId } } : { outcome: { outcome: 'cancelled' } } });
      delete st.perms![requestId];
      const t = st.turn;
      if (t && t.id === pr.turnId && t.parts[pr.idx]?.type === 'permission') {
        (t.parts[pr.idx] as any).status = decision === 'deny' ? 'denied' : 'allowed';
        upsertTurn(ctx, t);
      }
      if (!Object.keys(st.perms ?? {}).length) ctx.setStatus(st.busy ? 'running' : 'idle');
    },

    respondQuestion(_requestId, _answers, _ctx) {
      // ACP no tiene preguntas tipo AskUserQuestion.
    },

    ...(o.fork ? {
      /** /btw: copia de la sesión (session/fork), se pregunta allí y se cierra; la sesión de verdad no se toca */
      async sideQuestion(question: string, history: { question: string; response: string }[], ctx: AdapterCtx): Promise<string> {
        for (let i = 0; i < 360 && !(S(ctx).sid && S(ctx).phase === 'ready') && S(ctx).phase !== 'failed'; i++) await new Promise((r) => setTimeout(r, 500));
        const st = S(ctx);
        if (!st.sid || st.phase !== 'ready') throw new Error(`${o.name} no ha terminado de arrancar; prueba otra vez`);
        const r = await call(ctx, 'session/fork', { sessionId: st.sid, cwd: ctx.chat.cwd, mcpServers: [] }, 60_000);
        const fsid: string | undefined = r?.sessionId;
        if (!fsid) throw new Error(`${o.name} no ha podido abrir la pregunta aparte`);
        sides.set(fsid, { text: '' });
        try {
          const previas = history.map((h) => `Pregunta aparte anterior: ${h.question}\nRespuesta: ${h.response}`).join('\n\n');
          const text = `${previas ? `${previas}\n\n` : ''}[Pregunta rápida aparte (/btw): responde breve, solo con lo que ya sabes de esta conversación y sin usar herramientas.]\n\n${question}`;
          await call(ctx, 'session/prompt', { sessionId: fsid, prompt: [{ type: 'text', text }] }, 300_000);
          const out = sides.get(fsid)?.text.trim() ?? '';
          if (!out) throw new Error(`${o.name} no ha dado respuesta`);
          return out;
        } finally {
          sides.delete(fsid);
          request(ctx, 'session/close', { sessionId: fsid });
        }
      },
    } : {}),

    interrupt(ctx) {
      const st = S(ctx);
      // lo que estaba en cola NO se tira: se envía al parar el turno, igual que hace Claude Code (claude -p)
      for (const [rid, pr] of Object.entries(st.perms ?? {})) {
        send(ctx, { id: pr.rpcId, result: { outcome: { outcome: 'cancelled' } } });
        delete st.perms![rid];
      }
      if (st.sid && st.busy) send(ctx, { method: 'session/cancel', params: { sessionId: st.sid } });
      else ctx.setStatus('idle');
    },
  };
  return adapter;
}

function permTitle(toolTitle: string): string {
  // «Ejecutó `ls`» → «Quiere ejecutar `ls`»
  const map: [RegExp, string][] = [
    [/^Ejecutó /, 'Quiere ejecutar '], [/^Leyó /, 'Quiere leer '], [/^Editó /, 'Quiere editar '],
    [/^Escribió /, 'Quiere escribir '], [/^Borró /, 'Quiere borrar '], [/^Movió /, 'Quiere mover '],
    [/^Buscó en la web /, 'Quiere buscar en la web '], [/^Buscó /, 'Quiere buscar '], [/^Consultó /, 'Quiere consultar '],
    [/^Listó /, 'Quiere listar '], [/^Usó /, 'Quiere usar '], [/^Delegó/, 'Quiere delegar'],
  ];
  for (const [re, rep] of map) if (re.test(toolTitle)) return toolTitle.replace(re, rep);
  return `Pide permiso: ${toolTitle}`;
}

/** Diff unificado mínimo (sin LCS: bloque viejo/nuevo) para enseñar en tarjetas. */
export function simpleDiff(path: string | undefined, oldText: string | null | undefined, newText: string | null | undefined): string {
  const a = (oldText ?? '').split('\n');
  const b = (newText ?? '').split('\n');
  // recortar prefijo/sufijo comunes
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  let j = 0;
  while (j < a.length - i && j < b.length - i && a[a.length - 1 - j] === b[b.length - 1 - j]) j++;
  const ctxA = Math.max(0, i - 2);
  const out = [`--- ${path ?? 'a'}`, `+++ ${path ?? 'b'}`, `@@ -${ctxA + 1} +${ctxA + 1} @@`];
  for (let k = ctxA; k < i; k++) out.push(` ${a[k]}`);
  for (let k = i; k < a.length - j; k++) out.push(`-${a[k]}`);
  for (let k = i; k < b.length - j; k++) out.push(`+${b[k]}`);
  for (let k = a.length - j; k < Math.min(a.length, a.length - j + 2); k++) out.push(` ${a[k]}`);
  return clip(out.join('\n'), 8000);
}
