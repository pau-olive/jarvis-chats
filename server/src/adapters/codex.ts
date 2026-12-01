// Adaptador de Codex (suscripción ChatGPT de Pau) vía `codex app-server` (JSON-RPC v2 por stdio).
//
// CODEX_HOME=~/.codex-happier (auth.json y config.toml enlazados a ~/.codex). NUNCA ~/.codex:
// el app-server de Jarvis tiene allí su candado y el nuestro se quedaría esperando.
//
// Protocolo (codex-cli 0.163, `codex app-server generate-ts`):
//   → initialize {clientInfo, capabilities:{experimentalApi:true}}  → notificación `initialized`
//   → thread/start {cwd, model?, approvalPolicy:'never'|'on-request', sandbox:'danger-full-access'|'workspace-write' (JC_PERMISOS), developerInstructions}
//     | thread/resume {threadId, cwd, excludeTurns:true}
//   → turn/start {threadId, input:[{type:'text', text, text_elements:[]}], model?}  ← {turn:{id}}
//   → turn/interrupt {threadId, turnId}
//   ← item/started|item/completed {item: agentMessage|reasoning|commandExecution|fileChange|mcpToolCall|webSearch|…}
//   ← item/agentMessage/delta, item/reasoning/summaryTextDelta|textDelta, turn/plan/updated,
//     turn/completed {turn:{status, error}}, error {error, willRetry}, thread/name/updated
//   ← (peticiones) item/commandExecution/requestApproval, item/fileChange/requestApproval,
//     item/permissions/requestApproval → parte 'permission'; item/tool/requestUserInput → parte 'question'
//   model/list (listTargets), thread/list (listNativeThreads), thread/read (loadHistory).
import { instruccionSalida } from '../archivos.ts';
import { instruccionMovil } from '../movil.ts';
import { instruccionEquipo, quitarEtiquetaEquipo } from '../equipo.ts';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AdapterCtx, AgentAdapter, AgentTarget, ChatRecord, LaunchSpec, Message, ModelOption, Part, Question } from '../../../shared/types.ts';
import {
  baseName, cleanCommand, clearTimer, clip, codeSpan, newMsgId, newTurn, pushPart, setTimer, streamText, systemError,
  toolOutputText, upsertTurn, cerrarMetricas, type TurnState,
} from './acp.ts';
import { SIN_PERMISOS } from '../permisos.ts';

const HOME = process.env.HOME || os.homedir();
const BIN = process.env.JC_CODEX_BIN || path.join(HOME, '.local/bin/codex');
export const CODEX_HOME = process.env.JC_CODEX_HOME || path.join(HOME, '.codex-happier');

// JC_PERMISOS=nunca (por defecto): sin aprobaciones y sin sandbox. requestUserInput sigue llegando.
const APPROVAL_POLICY = SIN_PERMISOS ? 'never' : 'on-request';
const SANDBOX = SIN_PERMISOS ? 'danger-full-access' : 'workspace-write';
const DEV_INSTRUCTIONS = 'Respondes a Pau desde Jarvis Chats, una app de chat en su móvil: responde en español, claro y sin rodeos; usa markdown ligero.';

function envFor(): Record<string, string> {
  return { HOME, CODEX_HOME, PATH: `${path.join(HOME, '.local/bin')}:${process.env.PATH || '/usr/local/bin:/usr/bin:/bin'}` };
}

/** Modelo de config.toml (clave `model` de nivel superior). */
function configModel(): string | undefined {
  try {
    const txt = fs.readFileSync(path.join(CODEX_HOME, 'config.toml'), 'utf8');
    for (const line of txt.split('\n')) {
      if (/^\s*\[/.test(line)) break; // fin del nivel superior
      const m = line.match(/^\s*model\s*=\s*"([^"]+)"/);
      if (m) return m[1];
    }
  } catch { /* nada */ }
  return undefined;
}

// ------------------------------------------------------------------ RPC de un solo uso (listas e historial)

/**
 * Lanza un `codex app-server` efímero, hace initialize y ejecuta las llamadas en orden.
 * Devuelve los `result` (o lanza con el primer error). Siempre mata el proceso al acabar.
 */
export async function codexRpcOnce(calls: { method: string; params: unknown }[], timeoutMs = 15_000): Promise<any[]> {
  return new Promise((resolve, reject) => {
    const p = spawn(BIN, ['app-server'], { env: { ...process.env, ...envFor() }, cwd: HOME, stdio: ['pipe', 'pipe', 'ignore'] });
    const results: any[] = [];
    let buf = '';
    let step = -1; // -1 = initialize
    let finished = false;
    const done = (err: Error | null) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      try { p.stdin.end(); } catch { /* */ }
      setTimeout(() => { try { p.kill('SIGTERM'); } catch { /* */ } }, 200).unref?.();
      if (err) reject(err); else resolve(results);
    };
    const timer = setTimeout(() => done(new Error('codex app-server no contestó a tiempo')), timeoutMs);
    const write = (o: unknown) => { try { p.stdin.write(JSON.stringify(o) + '\n'); } catch (e) { done(e as Error); } };
    const next = () => {
      step++;
      if (step >= calls.length) return done(null);
      write({ jsonrpc: '2.0', id: 100 + step, method: calls[step].method, params: calls[step].params });
    };
    p.on('error', (e) => done(e));
    p.on('exit', () => done(new Error('codex app-server se cerró')));
    p.stdout.setEncoding('utf8');
    p.stdout.on('data', (d: string) => {
      buf += d;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i); buf = buf.slice(i + 1);
        let m: any;
        try { m = JSON.parse(line); } catch { continue; }
        if (m.method && m.id != null) { write({ jsonrpc: '2.0', id: m.id, error: { code: -32601, message: 'no soportado' } }); continue; }
        if (m.method) continue;
        if (m.id === 1) {
          if (m.error) return done(new Error(m.error.message || 'initialize falló'));
          write({ jsonrpc: '2.0', method: 'initialized' });
          next();
        } else if (m.id === 100 + step) {
          if (m.error) return done(new Error(m.error.message || `${calls[step].method} falló`));
          results.push(m.result);
          next();
        }
      }
    });
    write({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { clientInfo: { name: 'jarvis-chats', title: 'Jarvis Chats', version: '0.1.0' }, capabilities: { experimentalApi: true, requestAttestation: false } } });
  });
}

let modelsCache: { at: number; list: ModelOption[] } | null = null;

async function listModels(): Promise<ModelOption[]> {
  if (modelsCache && Date.now() - modelsCache.at < 10 * 60_000) return modelsCache.list;
  const def = configModel();
  let list: ModelOption[] = [];
  try {
    const [r] = await codexRpcOnce([{ method: 'model/list', params: { limit: 100 } }], 7000);
    for (const m of (r?.data ?? []) as any[]) {
      if (m.hidden) continue;
      list.push({ id: m.id ?? m.model, label: m.displayName || m.id });
    }
  } catch (e) {
    if (modelsCache) return modelsCache.list;
    console.warn('[codex] model/list:', (e as Error).message);
  }
  if (def && !list.some((m) => m.id === def)) list.unshift({ id: def, label: `${def} (config)` });
  list = list.map((m) => (m.id === def ? { ...m, default: true } : m));
  if (def) list.sort((a, b) => (b.default ? 1 : 0) - (a.default ? 1 : 0));
  if (list.length) modelsCache = { at: Date.now(), list };
  return list;
}

// ------------------------------------------------------------------ hilos nativos

export interface CodexNativeThread {
  id: string;            // threadId (sirve como nativeId del chat)
  title: string;         // nombre del hilo o primer mensaje recortado (~60)
  preview: string;
  cwd: string;
  model: string | null;
  createdAt: number;     // ms
  updatedAt: number;     // ms
  source: string;        // cli | vscode | exec | appServer…
}

function threadTitle(t: any): string {
  if (t?.name) return String(t.name);
  let p = String(t?.preview ?? '').trim();
  // los hilos de Happier llevan delante instrucciones inyectadas («# Session title …»): saltarlas
  if (p.startsWith('#')) {
    const parts = p.split(/\n{2,}/).filter((x) => x.trim() && !x.trim().startsWith('#') && !/change_title|title-change|Session title/i.test(x));
    p = parts[parts.length - 1] ?? p;
  }
  return clip(p.replace(/\s+/g, ' '), 60) || 'Hilo de Codex';
}

/**
 * Lista los hilos de Codex de CODEX_HOME (los más recientes primero).
 * Firma: listNativeThreads({limit?=50, cursor?, q?}) → {items: CodexNativeThread[], nextCursor: string|null}
 */
export async function listNativeThreads(opts: { limit?: number; cursor?: string | null; q?: string } = {}): Promise<{ items: CodexNativeThread[]; nextCursor: string | null }> {
  const [r] = await codexRpcOnce([{
    method: 'thread/list',
    params: { limit: opts.limit ?? 50, cursor: opts.cursor ?? null, sortKey: 'updated_at', searchTerm: opts.q || null },
  }]);
  const items = ((r?.data ?? []) as any[]).filter((t) => !t.parentThreadId && !t.ephemeral).map((t) => ({
    id: t.id,
    title: threadTitle(t),
    preview: clip(String(t.preview ?? '').replace(/\s+/g, ' '), 200),
    cwd: t.cwd,
    model: t.model ?? null,
    createdAt: (t.createdAt ?? 0) * 1000,
    updatedAt: (t.updatedAt ?? t.createdAt ?? 0) * 1000,
    source: typeof t.source === 'string' ? t.source : JSON.stringify(t.source),
  }));
  return { items, nextCursor: r?.nextCursor ?? null };
}

// ------------------------------------------------------------------ traducción de items → partes

function commandTitle(item: any): string {
  const acts: any[] = Array.isArray(item.commandActions) ? item.commandActions : [];
  if (acts.length === 1) {
    const a = acts[0];
    if (a.type === 'read') return `Leyó ${a.name || baseName(a.path)}`;
    if (a.type === 'listFiles') return `Listó ${a.path ? baseName(a.path) : 'la carpeta'}`;
    if (a.type === 'search') return a.query ? `Buscó «${clip(a.query, 50)}»` : 'Buscó en el código';
  }
  return `Ejecutó ${codeSpan(cleanCommand(item.command))}`;
}

function fileChangeTitle(item: any): string {
  const ch: any[] = Array.isArray(item.changes) ? item.changes : [];
  if (!ch.length) return 'Editó archivos';
  if (ch.length > 1) return `Editó ${ch.length} archivos`;
  const c = ch[0];
  const k = c.kind?.type;
  return `${k === 'add' ? 'Creó' : k === 'delete' ? 'Borró' : 'Editó'} ${baseName(c.path)}`;
}

function fileChangeDiff(item: any): string {
  const ch: any[] = Array.isArray(item?.changes) ? item.changes : [];
  return clip(ch.map((c) => (String(c.diff || '').startsWith('---') ? c.diff : `--- ${c.path}\n+++ ${c.path}\n${c.diff ?? ''}`)).join('\n'), 8000);
}

function mapStatus(s: string | undefined): 'running' | 'done' | 'error' {
  if (s === 'completed') return 'done';
  if (s === 'failed' || s === 'declined') return 'error';
  return 'running';
}

/** Parte 'tool' para un item de herramienta (o null si el item no es de herramienta). */
function itemToolPart(item: any): Part | null {
  switch (item?.type) {
    case 'commandExecution':
      return {
        type: 'tool', toolId: item.id, name: 'Bash', title: commandTitle(item),
        input: { command: cleanCommand(item.command), cwd: item.cwd },
        ...(item.aggregatedOutput != null ? { output: clip(item.aggregatedOutput, 6000) + (item.exitCode ? `\n(código de salida ${item.exitCode})` : '') } : {}),
        status: item.status === 'completed' && item.exitCode ? 'error' : mapStatus(item.status),
      };
    case 'fileChange':
      return {
        type: 'tool', toolId: item.id, name: 'Edit', title: fileChangeTitle(item),
        input: { changes: (item.changes ?? []).map((c: any) => ({ path: c.path, kind: c.kind?.type })) },
        output: fileChangeDiff(item) || undefined, status: mapStatus(item.status),
      };
    case 'mcpToolCall':
      return {
        type: 'tool', toolId: item.id, name: `${item.server}.${item.tool}`, title: `Usó ${item.tool} (${item.server})`,
        input: item.arguments, status: item.error ? 'error' : mapStatus(item.status),
        ...(item.error ? { output: item.error.message } : item.result ? { output: toolOutputText(item.result.structuredContent ?? item.result.content) } : {}),
      };
    case 'dynamicToolCall':
      return {
        type: 'tool', toolId: item.id, name: item.tool, title: `Usó ${item.tool}`, input: item.arguments,
        status: item.success === false ? 'error' : mapStatus(item.status),
        ...(item.contentItems ? { output: toolOutputText(item.contentItems) } : {}),
      };
    case 'webSearch': {
      const q = item.query || item.action?.query || item.action?.queries?.[0];
      const url = item.action?.url;
      return {
        type: 'tool', toolId: item.id, name: 'WebSearch',
        title: url ? `Abrió ${(() => { try { return new URL(url).host; } catch { return url; } })()}` : q ? `Buscó en la web «${clip(q, 60)}»` : 'Buscó en la web',
        input: { query: q, action: item.action }, status: 'done',
      };
    }
    case 'imageView':
      return { type: 'tool', toolId: item.id, name: 'ImageView', title: `Miró la imagen ${baseName(item.path)}`, input: { path: item.path }, status: 'done' };
    case 'imageGeneration':
      return { type: 'tool', toolId: item.id, name: 'ImageGeneration', title: 'Generó una imagen', input: {}, status: mapStatus(item.status) };
    case 'collabAgentToolCall':
      return {
        type: 'tool', toolId: item.id, name: `Agent.${item.tool}`, title: item.prompt ? `Delegó: ${clip(item.prompt, 60)}` : 'Coordinó subagentes',
        input: { prompt: item.prompt, model: item.model }, status: item.status === 'completed' ? 'done' : item.status === 'failed' ? 'error' : 'running',
      };
    case 'contextCompaction':
      return { type: 'tool', toolId: item.id, name: 'Compact', title: 'Compactó el contexto', input: {}, status: 'done' };
    case 'enteredReviewMode':
      return { type: 'tool', toolId: item.id, name: 'Review', title: 'Empezó una revisión', input: { review: item.review }, status: 'done' };
    case 'exitedReviewMode':
      return { type: 'tool', toolId: item.id, name: 'Review', title: 'Terminó la revisión', input: {}, output: item.review, status: 'done' };
  }
  return null;
}

// ------------------------------------------------------------------ estado por chat

interface Req { rpcId: number | string; method: string; idx: number; turnId: string; questions?: { id: string; question: string }[]; params?: any }
interface CxState {
  nid?: number;
  pend?: Record<string, { m: string; v?: string }>;
  phase?: 'init' | 'thread' | 'ready' | 'failed';
  inited?: boolean;
  tid?: string;
  turnId?: string;
  model?: string;       // modelo aplicado en el hilo
  q?: (QItem | string)[];
  busy?: boolean;
  turn?: TurnState;
  /** mensaje del asistente anterior al último mensaje metido a mitad de turno (sus herramientas aún pueden terminar) */
  prevTurn?: TurnState;
  /** ids de mensajes metidos con turn/steer que Codex aún no ha incorporado */
  steered?: string[];
  /** este turno ya no admite turn/steer (lo rechazó): lo pendiente espera al siguiente */
  noSteer?: boolean;
  reqs?: Record<string, Req>;
  lastErr?: string;
}
interface QItem { text: string; id?: string }
const S = (ctx: AdapterCtx) => ctx.state as CxState;
const qItem = (x: QItem | string): QItem => (typeof x === 'string' ? { text: x } : x);

// llamadas que esperan su respuesta (/btw, editar): fuera del estado serializable
const waiters = new Map<string, { resolve: (r: any) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }>();
function call(ctx: AdapterCtx, method: string, params: unknown, timeoutMs = 60_000): Promise<any> {
  const id = request(ctx, method, params);
  const key = `${ctx.chatId}:${id}`;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { waiters.delete(key); reject(new Error('Codex no ha respondido a tiempo')); }, timeoutMs);
    waiters.set(key, { resolve, reject, timer });
  });
}
/** Espera a que Codex haya arrancado y tenga el hilo abierto (hasta 2 min) */
async function listo(ctx: AdapterCtx) {
  for (let i = 0; i < 240; i++) {
    const st = S(ctx);
    if (st.tid && st.phase === 'ready') return;
    if (st.phase === 'failed') break;
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error('Codex no ha terminado de arrancar; prueba otra vez');
}

/** /btw en marcha: hilo efímero (fork) → texto que va diciendo y cómo acabar */
const sides = new Map<string, { text: string; done: (r: string | Error) => void }>();
const send = (ctx: AdapterCtx, msg: Record<string, unknown>) => ctx.write(JSON.stringify({ jsonrpc: '2.0', ...msg }));
function request(ctx: AdapterCtx, method: string, params: unknown, v?: string): number {
  const st = S(ctx);
  const id = (st.nid = (st.nid ?? Math.floor(Date.now() % 1e6) * 10) + 1);
  (st.pend ??= {})[String(id)] = { m: method, v };
  send(ctx, { id, method, params });
  return id;
}

const wantModel = (chat: ChatRecord) => (chat.model && chat.model !== 'default' ? chat.model : undefined);

function startHandshake(ctx: AdapterCtx) {
  const st = S(ctx);
  if (st.inited) openThread(ctx);
  else {
    st.phase = 'init';
    request(ctx, 'initialize', { clientInfo: { name: 'jarvis-chats', title: 'Jarvis Chats', version: '0.1.0' }, capabilities: { experimentalApi: true, requestAttestation: false } });
  }
  setTimer(`cx:${ctx.chatId}:hs`, 60_000, () => {
    const s2 = S(ctx);
    if (s2.phase === 'init' || s2.phase === 'thread') handshakeFailed(ctx, 'Codex no ha arrancado a tiempo. Vuelve a enviar el mensaje en un momento.');
  });
}

function handshakeFailed(ctx: AdapterCtx, text: string) {
  const st = S(ctx);
  clearTimer(`cx:${ctx.chatId}:hs`);
  st.phase = 'failed';
  const had = (st.q?.length ?? 0) > 0;
  st.q = [];
  systemError(ctx, text);
  ctx.setStatus(had ? 'error' : 'idle', clip(text, 200));
}

function openThread(ctx: AdapterCtx, forceNew = false) {
  const st = S(ctx);
  st.phase = 'thread';
  const common = { cwd: ctx.chat.cwd || HOME, approvalPolicy: APPROVAL_POLICY, sandbox: SANDBOX, ...(wantModel(ctx.chat) ? { model: wantModel(ctx.chat) } : {}) };
  if (ctx.chat.nativeId && !forceNew) request(ctx, 'thread/resume', { threadId: ctx.chat.nativeId, ...common, excludeTurns: true }, ctx.chat.nativeId);
  else request(ctx, 'thread/start', { ...common, developerInstructions: DEV_INSTRUCTIONS + ' ' + instruccionSalida(ctx.chat.id) + ' ' + instruccionMovil() + ' ' + instruccionEquipo() });
}

function flush(ctx: AdapterCtx) {
  const st = S(ctx);
  if (st.phase !== 'ready' || st.busy || !st.q?.length) return;
  const it = qItem(st.q.shift()!);
  st.busy = true;
  st.turn = turnoCodex();
  st.prevTurn = undefined;
  st.turnId = undefined;
  st.noSteer = false;
  st.steered = [];
  st.lastErr = undefined;
  const m = wantModel(ctx.chat);
  const modelChange = m && m !== st.model ? { model: m } : {};
  if (m) st.model = m;
  request(ctx, 'turn/start', {
    threadId: st.tid, input: [{ type: 'text', text: it.text, text_elements: [] }], ...modelChange,
    ...(it.id ? { clientUserMessageId: it.id } : {}),
  });
  if (it.id) ctx.emit({ type: 'user.delivered', messageId: it.id });
  ctx.setStatus('running');
}

/** Como Codex en la terminal: lo que se escribe con un turno en marcha entra en ESE turno (turn/steer). */
function steerQueued(ctx: AdapterCtx) {
  const st = S(ctx);
  if (!st.busy || !st.turnId || st.noSteer || !st.tid) return;
  while (st.q?.length) {
    const it = qItem(st.q.shift()!);
    if (it.id) (st.steered ??= []).push(it.id);
    request(ctx, 'turn/steer', {
      threadId: st.tid, expectedTurnId: st.turnId, input: [{ type: 'text', text: it.text, text_elements: [] }],
      ...(it.id ? { clientUserMessageId: it.id } : {}),
    }, JSON.stringify(it));
  }
}

/** Codex ya ha incorporado un mensaje metido a mitad de turno: lo que responda va en un mensaje nuevo, debajo. */
function steerDelivered(ctx: AdapterCtx, id: string) {
  const st = S(ctx);
  const i = st.steered?.indexOf(id) ?? -1;
  if (i < 0) return;
  st.steered!.splice(i, 1);
  if (st.turn?.parts.length) { st.prevTurn = st.turn; st.turn = turnoCodex(); }
  ctx.emit({ type: 'user.delivered', messageId: id });
}

/** Turno de Codex: la velocidad se mide sobre el texto visible (su razonamiento solo llega resumido) */
function turnoCodex(): TurnState {
  const t = newTurn();
  t.soloTexto = true;
  return t;
}

function finishTurn(ctx: AdapterCtx, extra?: Part, failed?: string) {
  const st = S(ctx);
  const t = st.turn;
  if (t) {
    if (extra) t.parts.push(extra);
    for (const p of t.parts) {
      if (p.type === 'permission' && p.status === 'pending') p.status = 'denied';
      if (p.type === 'question' && p.status === 'pending') p.status = 'answered';
      if (p.type === 'tool' && p.status === 'running') p.status = 'done';
    }
    cerrarMetricas(t);
    upsertTurn(ctx, t);
  } else if (extra) {
    ctx.emit({ type: 'message.upsert', message: { id: newMsgId('a'), role: 'assistant', createdAt: Date.now(), parts: [extra] } });
  }
  const pt = st.prevTurn;
  if (pt) { for (const p of pt.parts) if (p.type === 'tool' && p.status === 'running') p.status = 'done'; upsertTurn(ctx, pt); }
  for (const id of st.steered ?? []) ctx.emit({ type: 'user.delivered', messageId: id });
  st.steered = [];
  st.prevTurn = undefined;
  st.turn = undefined;
  st.turnId = undefined;
  st.busy = false;
  st.reqs = {};
  if (st.q?.length) flush(ctx);
  else {
    const err = failed ?? (extra?.type === 'error' ? extra.text : undefined);
    ctx.setStatus(err ? 'error' : 'idle', err ? clip(err, 200) : undefined);
  }
}

function friendlyCodexError(e: any): string {
  const msg = String(e?.message ?? e ?? 'Error desconocido');
  const info = e?.codexErrorInfo;
  const kind = typeof info === 'string' ? info : info && typeof info === 'object' ? Object.keys(info)[0] : '';
  if (/usageLimit|rateLimit|429|too many/i.test(kind + msg)) return `Codex: se ha alcanzado el límite de uso de la suscripción. ${clip(msg, 300)}`;
  if (/unauthorized|401|login|auth/i.test(kind + msg)) return `Codex no está autenticado o la sesión caducó. ${clip(msg, 300)}`;
  if (/contextWindow|context window/i.test(kind + msg)) return 'Codex: la conversación ha llenado la ventana de contexto. Empieza un chat nuevo.';
  return `Error de Codex: ${clip(msg + (e?.additionalDetails ? ` (${e.additionalDetails})` : ''), 600)}`;
}

function curTurn(st: CxState): TurnState {
  return (st.turn ??= turnoCodex());
}

function upsertItemPart(ctx: AdapterCtx, item: any) {
  const st = S(ctx);
  const part = itemToolPart(item);
  if (!part) return;
  // herramienta que empezó antes de un mensaje metido a mitad de turno: se actualiza donde estaba
  const pt = st.prevTurn;
  const t = pt && pt.keys[`item:${item.id}`] != null && st.turn?.keys[`item:${item.id}`] == null ? pt : curTurn(st);
  const idx = t.keys[`item:${item.id}`];
  if (idx != null) {
    const prev = t.parts[idx] as any;
    if (prev?.type === 'tool' && prev.output && !(part as any).output) (part as any).output = prev.output;
    t.parts[idx] = part;
    upsertTurn(ctx, t);
  } else pushPart(ctx, t, part, `item:${item.id}`);
}

function onNotification(ctx: AdapterCtx, method: string, p: any) {
  const st = S(ctx);
  const side = p?.threadId ? sides.get(p.threadId) : undefined;
  if (side) {
    if (method === 'item/completed' && p.item?.type === 'agentMessage' && p.item.text) side.text = side.text ? `${side.text}\n\n${p.item.text}` : p.item.text;
    else if (method === 'turn/completed') side.done(p.turn?.status === 'failed' ? new Error(friendlyCodexError(p.turn.error)) : side.text);
    return;
  }
  if (p?.threadId && st.tid && p.threadId !== st.tid) return; // subagentes u otros hilos
  switch (method) {
    case 'turn/started':
      if (p?.turn?.id) st.turnId = p.turn.id;
      steerQueued(ctx);
      return;
    case 'item/agentMessage/delta':
      streamText(ctx, curTurn(st), 'text', p.delta ?? '', p.itemId);
      return;
    case 'item/reasoning/summaryTextDelta':
    case 'item/reasoning/textDelta':
      streamText(ctx, curTurn(st), 'thinking', p.delta ?? '', `${p.itemId}`);
      return;
    case 'item/reasoning/summaryPartAdded':
      return;
    case 'item/started':
    case 'item/completed': {
      const item = p?.item;
      if (!item) return;
      if (item.type === 'userMessage') { if (item.clientId) steerDelivered(ctx, item.clientId); return; }
      if (item.type === 'hookPrompt') return;
      const t = curTurn(st);
      if (item.type === 'agentMessage') {
        if (method === 'item/started') return;
        const idx = t.keys[`text:${item.id}`];
        if (idx != null) {
          if ((t.parts[idx] as any).text !== item.text) { (t.parts[idx] as any).text = item.text; upsertTurn(ctx, t); }
        } else if (item.text) streamText(ctx, t, 'text', item.text, item.id);
        return;
      }
      if (item.type === 'reasoning') {
        if (method === 'item/started') return;
        const txt = (item.summary?.length ? item.summary.join('\n\n') : (item.content ?? []).join('')).trim();
        const idx = t.keys[`thinking:${item.id}`];
        if (idx != null) { if (txt && (t.parts[idx] as any).text !== txt) { (t.parts[idx] as any).text = txt; upsertTurn(ctx, t); } }
        else if (txt) streamText(ctx, t, 'thinking', txt, item.id);
        return;
      }
      if (item.type === 'plan') {
        if (method === 'item/completed' && item.text) pushPart(ctx, t, { type: 'tool', toolId: item.id, name: 'plan', title: 'Propuso un plan', input: {}, output: item.text, status: 'done' }, `item:${item.id}`);
        return;
      }
      upsertItemPart(ctx, item);
      return;
    }
    case 'turn/plan/updated': {
      const t = curTurn(st);
      const steps: any[] = Array.isArray(p.plan) ? p.plan : [];
      const mark = (s: string) => (s === 'completed' ? '[x]' : s === 'inProgress' ? '[~]' : '[ ]');
      const out = [p.explanation, ...steps.map((s) => `- ${mark(s.status)} ${s.step}`)].filter(Boolean).join('\n');
      const part: Part = { type: 'tool', toolId: 'plan', name: 'plan', title: 'Actualizó el plan', input: { plan: steps }, output: out, status: 'done' };
      const idx = t.keys.plan;
      if (idx != null) { t.parts[idx] = part; upsertTurn(ctx, t); } else pushPart(ctx, t, part, 'plan');
      return;
    }
    case 'thread/name/updated':
      if (p?.threadName) ctx.emit({ type: 'title', title: p.threadName });
      return;
    case 'error': {
      if (p?.willRetry) { ctx.setStatus('running', `Reintentando: ${clip(String(p.error?.message ?? ''), 120)}`); return; }
      const text = friendlyCodexError(p?.error);
      st.lastErr = text;
      pushPart(ctx, curTurn(st), { type: 'error', text });
      return;
    }
    case 'thread/tokenUsage/updated': {
      // tokens de la última llamada al modelo: se suman los del turno (solo el texto visible, sin el razonamiento oculto)
      const l = p?.tokenUsage?.last;
      if (st.turn && l && typeof l.outputTokens === 'number' && (!st.turnId || !p.turnId || p.turnId === st.turnId)) {
        st.turn.outTok = (st.turn.outTok ?? 0) + Math.max(0, l.outputTokens - (l.reasoningOutputTokens ?? 0));
      }
      return;
    }
    case 'turn/completed': {
      const turn = p?.turn ?? {};
      if (st.turnId && turn.id && turn.id !== st.turnId) return;
      if (turn.status === 'failed') {
        const text = friendlyCodexError(turn.error);
        // si la notificación `error` ya lo mostró, no duplicarlo
        finishTurn(ctx, text !== st.lastErr ? { type: 'error', text } : undefined, text);
        return;
      }
      finishTurn(ctx);
      return;
    }
  }
}

function onServerRequest(ctx: AdapterCtx, msg: any) {
  const st = S(ctx);
  const p = msg.params ?? {};
  const t = curTurn(st);
  const reqId = `cx-${msg.id}`;
  const reg = (idx: number, extra: Partial<Req> = {}) => { (st.reqs ??= {})[reqId] = { rpcId: msg.id, method: msg.method, idx, turnId: t.id, ...extra }; };
  // Sin permisos: con approvalPolicy 'never' no deberían llegar aprobaciones; si llega alguna, se acepta sola.
  if (SIN_PERMISOS) {
    switch (msg.method) {
      case 'item/commandExecution/requestApproval':
      case 'item/fileChange/requestApproval':
        send(ctx, { id: msg.id, result: { decision: 'accept' } });
        return;
      case 'item/permissions/requestApproval':
        send(ctx, { id: msg.id, result: { permissions: p.permissions ?? {}, scope: 'session' } });
        return;
      case 'execCommandApproval':
      case 'applyPatchApproval':
        send(ctx, { id: msg.id, result: { decision: 'approved_for_session' } });
        return;
    }
  }
  switch (msg.method) {
    case 'item/commandExecution/requestApproval': {
      const cmd = cleanCommand(p.command ?? '');
      const title = p.kind === 'network' || p.networkApprovalContext ? 'Quiere acceso a la red' : cmd ? `Quiere ejecutar ${codeSpan(cmd)}` : 'Quiere ejecutar un comando';
      const detail = [cmd && cmd.length > 70 ? cmd : '', p.reason, p.cwd ? `en ${p.cwd}` : ''].filter(Boolean).join('\n');
      const idx = pushPart(ctx, t, { type: 'permission', requestId: reqId, tool: 'Bash', title, ...(detail ? { detail } : {}), status: 'pending' });
      reg(idx, { params: { available: p.availableDecisions, amendment: p.proposedExecpolicyAmendment } });
      ctx.setStatus('waiting_permission', title);
      return;
    }
    case 'item/fileChange/requestApproval': {
      const ti = t.keys[`item:${p.itemId}`];
      const tool: any = ti != null ? t.parts[ti] : null;
      const diff = tool?.output as string | undefined;
      const title = tool?.title ? String(tool.title).replace(/^(Editó|Creó|Borró)/, (v: string) => ({ Editó: 'Quiere editar', Creó: 'Quiere crear', Borró: 'Quiere borrar' } as Record<string, string>)[v]) : 'Quiere modificar archivos';
      const detail = [p.reason, p.grantRoot ? `Pide escribir en ${p.grantRoot}` : ''].filter(Boolean).join('\n');
      const idx = pushPart(ctx, t, { type: 'permission', requestId: reqId, tool: 'Edit', title, ...(detail ? { detail } : {}), ...(diff ? { diff } : {}), status: 'pending' });
      reg(idx);
      ctx.setStatus('waiting_permission', title);
      return;
    }
    case 'item/permissions/requestApproval': {
      const perms = p.permissions ?? {};
      const what = [perms.network ? 'red' : '', perms.fileSystem ? 'archivos' : ''].filter(Boolean).join(' y ');
      const title = `Pide permisos extra${what ? ` (${what})` : ''}`;
      const idx = pushPart(ctx, t, { type: 'permission', requestId: reqId, tool: 'Permisos', title, detail: [p.reason, clip(JSON.stringify(perms), 500)].filter(Boolean).join('\n'), status: 'pending' });
      reg(idx, { params: { permissions: perms } });
      ctx.setStatus('waiting_permission', title);
      return;
    }
    case 'item/tool/requestUserInput': {
      const qs: any[] = Array.isArray(p.questions) ? p.questions : [];
      const questions: Question[] = qs.map((q) => ({
        question: q.question, header: q.header || undefined, multiSelect: false,
        options: (q.options ?? []).map((o: any) => ({ label: o.label, description: o.description || undefined })),
      }));
      const idx = pushPart(ctx, t, { type: 'question', requestId: reqId, questions, status: 'pending' });
      reg(idx, { questions: qs.map((q) => ({ id: q.id, question: q.question })) });
      ctx.setStatus('waiting_answer', questions[0]?.question);
      return;
    }
    case 'mcpServer/elicitation/request':
      send(ctx, { id: msg.id, result: { action: 'decline', content: null, _meta: null } });
      return;
    case 'execCommandApproval':
    case 'applyPatchApproval':
      send(ctx, { id: msg.id, result: { decision: 'denied' } });
      return;
    default:
      send(ctx, { id: msg.id, error: { code: -32601, message: `No soportado por Jarvis Chats: ${msg.method}` } });
  }
}

function onResponse(ctx: AdapterCtx, msg: any) {
  const st = S(ctx);
  const key = String(msg.id);
  const p = st.pend?.[key];
  if (!p) return;
  delete st.pend![key];
  const err = msg.error ? String(msg.error.message ?? JSON.stringify(msg.error)) : null;
  const w = waiters.get(`${ctx.chatId}:${key}`);
  if (w) {
    waiters.delete(`${ctx.chatId}:${key}`); clearTimeout(w.timer);
    if (err) w.reject(new Error(err)); else w.resolve(msg.result ?? {});
    return;
  }
  switch (p.m) {
    case 'turn/steer': {
      if (!err || !p.v) return;
      // el turno ya acababa: lo que no entró se manda en el siguiente, como mensaje nuevo
      const it = JSON.parse(p.v) as QItem;
      if (it.id && st.steered) st.steered = st.steered.filter((x) => x !== it.id);
      st.noSteer = true;
      (st.q ??= []).unshift(it);
      if (!st.busy) flush(ctx);
      return;
    }
    case 'initialize':
      if (err && !/already initialized/i.test(err)) return handshakeFailed(ctx, `Codex no ha podido arrancar: ${clip(err, 300)}`);
      st.inited = true;
      send(ctx, { method: 'initialized' });
      openThread(ctx);
      return;
    case 'thread/resume':
    case 'thread/start': {
      if (err) {
        if (p.m === 'thread/resume') {
          systemError(ctx, `No se pudo retomar el hilo anterior de Codex (${clip(err, 160)}). Empiezo uno nuevo.`);
          openThread(ctx, true);
          return;
        }
        return handshakeFailed(ctx, `Codex no ha podido abrir el hilo: ${clip(err, 300)}`);
      }
      clearTimer(`cx:${ctx.chatId}:hs`);
      const r = msg.result ?? {};
      st.tid = r.thread?.id ?? p.v;
      st.model = r.model ?? st.model;
      if (st.tid) ctx.setNativeId(st.tid);
      if (p.m === 'thread/start' && r.thread?.name) ctx.emit({ type: 'title', title: r.thread.name });
      st.phase = 'ready';
      flush(ctx);
      return;
    }
    case 'turn/start':
      if (err) { finishTurn(ctx, { type: 'error', text: friendlyCodexError({ message: err }) }); return; }
      if (msg.result?.turn?.id) { st.turnId = msg.result.turn.id; steerQueued(ctx); }
      return;
    case 'turn/interrupt':
      return;
  }
}

function respond(ctx: AdapterCtx, requestId: string, result: unknown, newStatus: 'allowed' | 'denied' | 'answered', answers?: Record<string, string>) {
  const st = S(ctx);
  const r = st.reqs?.[requestId];
  if (!r) return;
  send(ctx, { id: r.rpcId, result });
  delete st.reqs![requestId];
  const t = st.turn;
  if (t && t.id === r.turnId) {
    const part = t.parts[r.idx] as any;
    if (part && (part.type === 'permission' || part.type === 'question')) {
      part.status = newStatus;
      if (answers) part.answers = answers;
      upsertTurn(ctx, t);
    }
  }
  if (!Object.keys(st.reqs ?? {}).length) ctx.setStatus(st.busy ? 'running' : 'idle');
}

// ------------------------------------------------------------------ historial (thread/read)

function userText(item: any): string {
  return quitarEtiquetaEquipo((item.content ?? []).map((c: any) => (c.type === 'text' ? c.text : c.type === 'localImage' ? `[imagen ${baseName(c.path)}]` : '')).join(''));
}

export function turnsToMessages(threadId: string, turns: any[]): Message[] {
  const out: Message[] = [];
  for (const turn of turns ?? []) {
    const ts = (turn.startedAt ?? 0) * 1000 || Date.now();
    let asst: Message | null = null;
    for (const item of turn.items ?? []) {
      if (item.type === 'userMessage') {
        asst = null;
        out.push({ id: item.clientId || `cx-${item.id}`, role: 'user', createdAt: ts, parts: [{ type: 'text', text: userText(item) }] });
        continue;
      }
      if (!asst) { asst = { id: `cx-${turn.id}-${out.length}`, role: 'assistant', createdAt: ts, parts: [] }; out.push(asst); }
      if (item.type === 'agentMessage' && item.text) asst.parts.push({ type: 'text', text: item.text });
      else if (item.type === 'reasoning') {
        const txt = (item.summary?.length ? item.summary.join('\n\n') : '').trim();
        if (txt) asst.parts.push({ type: 'thinking', text: txt });
      } else if (item.type === 'plan' && item.text) asst.parts.push({ type: 'tool', toolId: item.id, name: 'plan', title: 'Propuso un plan', input: {}, output: item.text, status: 'done' });
      else { const tp = itemToolPart(item); if (tp) asst.parts.push(tp); }
    }
    if (turn.status === 'failed' && turn.error) (asst ?? out[out.length - 1])?.parts.push({ type: 'error', text: friendlyCodexError(turn.error) });
  }
  return out.filter((m) => m.parts.length);
}

// ------------------------------------------------------------------ adaptador

const adapter: AgentAdapter & { listNativeThreads: typeof listNativeThreads } = {
  kind: 'codex',

  async listTargets(): Promise<AgentTarget[]> {
    return [{ id: 'codex', kind: 'codex', label: 'Codex', models: await listModels() }];
  },

  command(chat): LaunchSpec {
    // request_user_input también en modo normal (sin esto Codex solo puede preguntar en modo plan)
    return { cmd: BIN, args: ['app-server', '-c', 'features.default_mode_request_user_input=true'], env: envFor(), cwd: chat.cwd || HOME };
  },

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
    if (msg.method && msg.id !== undefined && msg.id !== null) return onServerRequest(ctx, msg);
    if (msg.method) return onNotification(ctx, msg.method, msg.params);
    if (msg.id !== undefined) onResponse(ctx, msg);
  },

  sendUserMessage(text, ctx, _images, _docs, uuid) {
    const st = S(ctx);
    (st.q ??= []).push({ text, ...(uuid ? { id: uuid } : {}) });
    if (!st.phase || st.phase === 'failed') { startHandshake(ctx); ctx.setStatus('running'); return; }
    if (st.phase !== 'ready' || st.busy) { if (!st.busy) ctx.setStatus('running'); else steerQueued(ctx); return; }
    flush(ctx);
  },

  /** /btw: copia efímera del hilo (thread/fork), se pregunta allí y se tira; el hilo de verdad no se toca */
  async sideQuestion(question, history, ctx) {
    await listo(ctx);
    const st = S(ctx);
    const fork = await call(ctx, 'thread/fork', {
      threadId: st.tid, ephemeral: true, excludeTurns: true, approvalPolicy: 'never', sandbox: 'read-only',
    });
    const ftid: string | undefined = fork?.thread?.id;
    if (!ftid) throw new Error('Codex no ha podido abrir la pregunta aparte');
    const previas = history.map((h) => `Pregunta aparte anterior: ${h.question}\nRespuesta: ${h.response}`).join('\n\n');
    const prompt = `${previas ? `${previas}\n\n` : ''}[Pregunta rápida aparte (/btw): responde breve, solo con lo que ya sabes de esta conversación y sin usar herramientas.]\n\n${question}`;
    return new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => fin(new Error('Codex no ha respondido a tiempo')), 180_000);
      const fin = (r: string | Error) => {
        clearTimeout(timer);
        sides.delete(ftid);
        request(ctx, 'thread/unsubscribe', { threadId: ftid });
        if (r instanceof Error) reject(r); else if (!r.trim()) reject(new Error('Codex no ha dado respuesta')); else resolve(r);
      };
      sides.set(ftid, { text: '', done: fin });
      call(ctx, 'turn/start', { threadId: ftid, input: [{ type: 'text', text: prompt, text_elements: [] }] }).catch((e) => fin(e as Error));
    });
  },

  /** Editar: thread/revert quita el turno de ese mensaje y todos los posteriores (no toca ficheros, como en Codex). */
  async rewind(msgId, ctx) {
    await listo(ctx);
    const st = S(ctx);
    const itemId = msgId.startsWith('cx-') ? msgId.slice(3) : undefined;
    let cursor: string | null = null;
    for (let page = 0; page < 20; page++) {
      const r = await call(ctx, 'thread/turns/list', { threadId: st.tid, limit: 50, sortDirection: 'desc', itemsView: 'full', ...(cursor ? { cursor } : {}) });
      for (const turn of (r?.data ?? []) as any[]) {
        const users = ((turn.items ?? []) as any[]).filter((i) => i.type === 'userMessage');
        const hit = users.find((i) => (itemId ? i.id === itemId : i.clientId === msgId));
        if (!hit) continue;
        await call(ctx, 'thread/revert', { threadId: st.tid, beforeTurnId: turn.id });
        const first = users[0];
        return { prefillText: userText(hit), fromMessageId: first ? (first.clientId || `cx-${first.id}`) : undefined };
      }
      cursor = r?.nextCursor ?? null;
      if (!cursor) break;
    }
    throw new Error('No encuentro ese mensaje en el hilo de Codex');
  },

  respondPermission(requestId, decision, ctx) {
    const st = S(ctx);
    const r = st.reqs?.[requestId];
    if (!r) return;
    const status = decision === 'deny' ? 'denied' : 'allowed';
    if (r.method === 'item/permissions/requestApproval') {
      respond(ctx, requestId, decision === 'deny'
        ? { permissions: {}, scope: 'turn' }
        : { permissions: r.params?.permissions ?? {}, scope: decision === 'allow_always' ? 'session' : 'turn' }, status);
      return;
    }
    let d: unknown = decision === 'deny' ? 'decline' : decision === 'allow' ? 'accept' : 'acceptForSession';
    if (decision === 'allow_always' && r.method === 'item/commandExecution/requestApproval') {
      const av: any[] | undefined = r.params?.available;
      if (av && !av.includes('acceptForSession')) {
        const am = av.find((x) => x && typeof x === 'object' && 'acceptWithExecpolicyAmendment' in x);
        d = am ?? 'accept';
      }
    }
    respond(ctx, requestId, { decision: d }, status);
  },

  respondQuestion(requestId, answers, ctx) {
    const st = S(ctx);
    const r = st.reqs?.[requestId];
    if (!r) return;
    const out: Record<string, { answers: string[] }> = {};
    for (const q of r.questions ?? []) {
      const a = answers[q.question] ?? answers[q.id];
      if (a != null) out[q.id] = { answers: String(a).split(', ').map((x) => x.trim()).filter(Boolean) };
    }
    respond(ctx, requestId, { answers: out }, 'answered', answers);
  },

  interrupt(ctx) {
    const st = S(ctx);
    // lo que estaba en cola NO se tira: se envía al parar el turno, igual que hace Claude Code (claude -p)
    for (const [rid, r] of Object.entries(st.reqs ?? {})) {
      if (r.method === 'item/tool/requestUserInput') send(ctx, { id: r.rpcId, result: { answers: {} } });
      else if (r.method === 'item/permissions/requestApproval') send(ctx, { id: r.rpcId, result: { permissions: {}, scope: 'turn' } });
      else send(ctx, { id: r.rpcId, result: { decision: 'cancel' } });
      delete st.reqs![rid];
    }
    if (st.busy && st.tid && st.turnId) request(ctx, 'turn/interrupt', { threadId: st.tid, turnId: st.turnId });
    else if (!st.busy) ctx.setStatus('idle');
  },

  async loadHistory(chat: ChatRecord): Promise<Message[]> {
    if (!chat.nativeId) return [];
    const [r] = await codexRpcOnce([{ method: 'thread/read', params: { threadId: chat.nativeId, includeTurns: true } }], 20_000);
    return turnsToMessages(chat.nativeId, r?.thread?.turns ?? []);
  },

  listNativeThreads,
};

export default adapter;
export const codexAdapter = adapter;
