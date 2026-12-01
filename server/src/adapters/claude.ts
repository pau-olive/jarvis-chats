// Adaptador de Claude Code: lanza el binario oficial `claude` en modo -p stream-json
// y traduce su salida a mensajes de la app. Permisos y preguntas van por el protocolo
// de control por stdio (--permission-prompt-tool stdio), igual que el SDK oficial.
import { envSalida, bloqueoCloudflare } from '../salida.ts';
import { instruccionSalida } from '../archivos.ts';
import { instruccionMovil } from '../movil.ts';
import { instruccionEquipo } from '../equipo.ts';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AgentAdapter, AgentTarget, AdapterCtx, ChatRecord, DocumentAttachment, LaunchSpec, Message, ModelOption, Part, SubStep } from '../../../shared/types.ts';
import { newId, clip, oneLine } from '../util.ts';
import { guardarComandosClaude } from '../comandos.ts';
import { toolTitle, permissionTitle, permissionDetail, slimInput, toolResultText } from './claude-tools.ts';
import { metricas } from './metricas.ts';
import { parseTranscript } from './claude-transcript.ts';
import { bgTaskId, nuevaShell, outputFile, shellEnd } from './claude-shells.ts';
import { SIN_PERMISOS } from '../permisos.ts';
import { horaReinicio, cuandoVuelve, motivoParada } from '../paradas.ts';
import { leerMensajeASubagente } from '../../../shared/subagentes.ts';

const HOME = os.homedir();
const CLAUDE_BIN = process.env.JC_CLAUDE_BIN || path.join(HOME, '.local/bin/claude');
const DEFAULT_ACCOUNT = process.env.JC_CLAUDE_DEFAULT_ACCOUNT || 'principal';

export const CLAUDE_MODELS: ModelOption[] = [
  { id: 'claude-opus-5-5', label: 'Opus 5.5', default: true },
  { id: 'claude-sonnet-5-5', label: 'Sonnet 5.5' },
  { id: 'claude-fable-5-2', label: 'Fable 5.2' },
  { id: 'claude-fable-5-1', label: 'Fable 5.1' },
  { id: 'claude-haiku-5-5', label: 'Haiku 5.5' },
];

const SYSTEM_PROMPT =
  'Respondes dentro de «Jarvis Chats», la app de chats de Pau (móvil y Windows). Responde en español, claro y conciso, ' +
  'con markdown sencillo (sin tablas anchas). Si necesitas que Pau elija entre opciones, usa la herramienta AskUserQuestion.';

/** Esta conversación llegó sincronizada desde otra máquina y su carpeta original no existe aquí: se retoma
 *  con el texto completo (gracias al --resume) pero SIN los archivos, procesos en marcha ni permisos de aquella
 *  máquina. Sin este aviso, el modelo seguiría en silencio como si nada hubiera cambiado (ya ha pasado). */
function instruccionCwdAway(original: string): string {
  return `AVISO antes de nada: esta conversación empezó en la carpeta "${original}", en OTRA máquina, y esa carpeta ` +
    'no existe aquí (esta sesión corre en otra cuenta/host). Tienes el TEXTO de lo anterior, pero NO esos archivos ' +
    'ni ningún proceso o tarea en segundo plano que estuviera corriendo allí. En tu primera respuesta dile esto a ' +
    'Pau con claridad (qué carpeta era y que aquí no está disponible) antes de intentar continuar la tarea, en vez ' +
    'de actuar como si tuvieras acceso.';
}

export interface ClaudeAccount { name: string; dir: string; isDefault: boolean }

/** Cuentas: ~/.claude (por defecto) + cada carpeta de ~/.claude-cuentas/<nombre>/ */
export function claudeAccounts(): ClaudeAccount[] {
  const out: ClaudeAccount[] = [{ name: DEFAULT_ACCOUNT, dir: path.join(HOME, '.claude'), isDefault: true }];
  const extra = process.env.JC_CLAUDE_CUENTAS_DIR || path.join(HOME, '.claude-cuentas');
  try {
    for (const d of fs.readdirSync(extra, { withFileTypes: true })) {
      if (d.isDirectory() && !d.name.startsWith('.')) out.push({ name: d.name, dir: path.join(extra, d.name), isDefault: false });
    }
  } catch {}
  return out;
}

export function accountByName(name?: string): ClaudeAccount {
  const all = claudeAccounts();
  return all.find((a) => a.name === name) || all[0];
}

/** Busca <config>/projects/*\/<sessionId>.jsonl */
export function findTranscript(account: string | undefined, sessionId: string): string | null {
  const acc = accountByName(account);
  const proj = path.join(acc.dir, 'projects');
  try {
    for (const d of fs.readdirSync(proj)) {
      const f = path.join(proj, d, `${sessionId}.jsonl`);
      if (fs.existsSync(f)) return f;
    }
  } catch {}
  return null;
}

// ---------- estado por chat (serializable: se guarda con el chat) ----------
interface Pending { kind: 'permission' | 'question'; tool: string; input: any; suggestions?: any[]; msgId: string; partIndex: number }
interface CState {
  msg: Message | null;
  blocks: Record<string, number[]>; // id de mensaje API -> índice de bloque -> índice de parte (-1 omitido, -2 thinking perezoso)
  seen: Record<string, number>;     // bloques ya vistos en líneas `assistant` por mensaje API
  tools: Record<string, number>;    // toolUseId -> índice de parte
  pending: Record<string, Pending>;
  turns: number;
  reqSeq: number;
  /** uuids de mensajes del usuario escritos a Claude y que aún no ha leído (llega su eco con --replay-user-messages) */
  queue: string[];
  /** subagentes en segundo plano: toolUseId de la llamada Agent → dónde está su tarjeta */
  bg: Record<string, { msg: Message; idx: number; uses: number; now?: string }>;
  /** shells en segundo plano (Bash run_in_background / Monitor) que siguen corriendo: toolUseId → dónde está su tarjeta */
  sh: Record<string, { msg: Message; idx: number; taskId: string }>;
  /** taskId → fichero de salida (para leerla desde la app; se guardan las últimas 60) */
  shFiles: Record<string, string>;
  /** subagentes conocidos (agentId → su tarjeta): se les puede escribir con SendMessage aunque hayan terminado */
  agents: Record<string, { msg: Message; idx: number; toolId: string }>;
  /** agentIds a los que Pau acaba de escribir desde la app (el siguiente SendMessage a ellos es suyo, no del agente principal) */
  paraSub: string[];
  /** SendMessage que reanudó un subagente → toolId de su tarjeta (los pasos del subagente reanudado llegan con el id del SendMessage) */
  alias?: Record<string, string>;
  /** reintentos seguidos tras un bloqueo temporal de Cloudflare (403 «Attention Required») en este turno */
  cf?: number;
  /** velocidad del mensaje en curso: tokens de salida reales (usage de cada llamada a la API) y ms escribiendo
   *  (de su primer bloque a su message_delta; no cuenta herramientas ni la lectura del prompt) */
  met?: { out: number; genMs: number; t0?: number };
}

// Peticiones de control que esperan respuesta (/btw, rebobinar): fuera del estado serializable
const waiters = new Map<string, { resolve: (r: any) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }>();

function controlCall(ctx: AdapterCtx, request: Record<string, unknown>, timeoutMs: number): Promise<any> {
  const s = st(ctx);
  const id = `jc-${String(request.subtype)}-${++s.reqSeq}-${Date.now().toString(36)}`;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { waiters.delete(id); reject(new Error('Claude no ha respondido a tiempo')); }, timeoutMs);
    waiters.set(id, { resolve, reject, timer });
    ctx.write(JSON.stringify({ type: 'control_request', request_id: id, request }));
  });
}

function st(ctx: AdapterCtx): CState {
  const s = ctx.state as unknown as CState;
  if (!s.blocks) Object.assign(s, { msg: null, blocks: {}, seen: {}, tools: {}, pending: {}, turns: 0, reqSeq: 0, queue: [] });
  if (!s.queue) s.queue = [];
  if (!s.bg) s.bg = {};
  if (!s.sh) s.sh = {};
  if (!s.shFiles) s.shFiles = {};
  if (!s.agents) s.agents = {};
  if (!s.paraSub) s.paraSub = [];
  if (!s.alias) s.alias = {};
  return s;
}

function ensureMsg(ctx: AdapterCtx): Message {
  const s = st(ctx);
  if (!s.msg) {
    s.msg = { id: newId('a'), role: 'assistant', createdAt: Date.now(), parts: [] };
    s.blocks = {}; s.seen = {}; s.tools = {};
    s.met = { out: 0, genMs: 0 };
  }
  return s.msg;
}

const upsert = (ctx: AdapterCtx) => { const m = st(ctx).msg; if (m) ctx.emit({ type: 'message.upsert', message: m }); };

function addPart(ctx: AdapterCtx, p: Part): number {
  const m = ensureMsg(ctx);
  m.parts.push(p);
  return m.parts.length - 1;
}

function refreshStatus(ctx: AdapterCtx) {
  const s = st(ctx);
  const pend = Object.values(s.pending);
  if (pend.some((p) => p.kind === 'permission')) ctx.setStatus('waiting_permission');
  else if (pend.length) ctx.setStatus('waiting_answer');
  else ctx.setStatus(s.turns > 0 ? 'running' : 'idle');
}

function controlResponse(ctx: AdapterCtx, requestId: string, response: any) {
  ctx.write(JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id: requestId, response } }));
}

function controlError(ctx: AdapterCtx, requestId: string, error: string) {
  ctx.write(JSON.stringify({ type: 'control_response', response: { subtype: 'error', request_id: requestId, error } }));
}

function finishTurn(ctx: AdapterCtx, errorText?: string, totalMs?: number) {
  const s = st(ctx);
  if (s.msg && s.met && s.met.out > 0) {
    const m = metricas(s.met.out, s.met.genMs, 0, totalMs);
    if (m) s.msg.metrics = m;
  }
  // Claude junta en un mismo turno los mensajes que le llegan trabajando (un solo `result` para todos):
  // solo sigue ocupado si queda alguno que aún no ha leído, que abrirá un turno nuevo.
  s.turns = s.queue.length ? 1 : 0;
  if (s.msg) {
    for (const p of s.msg.parts) if (p.type === 'tool' && p.status === 'running' && !s.bg[p.toolId] && !s.sh[p.toolId]) p.status = 'done';
    if (errorText) s.msg.parts.push({ type: 'error', text: errorText });
    upsert(ctx);
  } else if (errorText) {
    ctx.emit({ type: 'message.upsert', message: { id: newId('e'), role: 'assistant', createdAt: Date.now(), parts: [{ type: 'error', text: errorText }] } });
  }
  s.msg = null;
  refreshStatus(ctx);
}

/** Claude contesta solo (p. ej. al acabar un subagente en segundo plano): es un turno aunque nadie haya escrito */
function autoTurn(ctx: AdapterCtx) {
  const s = st(ctx);
  if (s.turns === 0) { s.turns = 1; refreshStatus(ctx); }
}

/** Dónde está la tarjeta del subagente `toolId` (llamada Agent): en segundo plano, ya conocido (para escribirle) o en el turno actual */
function cardLoc(s: CState, toolId: string): { m: Message; idx: number } | undefined {
  const b = s.bg[toolId];
  if (b) return { m: b.msg, idx: b.idx };
  if (s.msg && s.tools[toolId] != null) return { m: s.msg, idx: s.tools[toolId] };
  const a = Object.values(s.agents).find((x) => x.toolId === toolId);
  return a ? { m: a.msg, idx: a.idx } : undefined;
}

/** Apunta el agentId del subagente en su tarjeta (la app enseña «Escribir al subagente») */
function conocerAgente(ctx: AdapterCtx, agentId: string, toolId: string) {
  const s = st(ctx);
  if (s.agents[agentId]) return;
  const loc = cardLoc(s, toolId);
  const p = loc?.m.parts[loc.idx] as any;
  if (!loc || !p || p.type !== 'tool') return;
  p.agentId = agentId;
  s.agents[agentId] = { msg: loc.m, idx: loc.idx, toolId };
  // no crece sin fin (va en state.json): solo los 30 últimos
  const ks = Object.keys(s.agents);
  for (const k of ks.slice(0, Math.max(0, ks.length - 30))) delete s.agents[k];
}

/** Tarjeta de un subagente: herramientas usadas y qué hace ahora (como «Agent … ⎿ n tool uses» de la terminal) */
function bgCard(ctx: AdapterCtx, toolId: string, patch?: { status?: 'done' | 'error'; output?: string }) {
  const s = st(ctx);
  const b = s.bg[toolId];
  const m = b?.msg ?? s.msg;
  const idx = b?.idx ?? s.tools[toolId];
  const p = m && idx != null ? (m.parts[idx] as any) : undefined;
  if (!p || p.type !== 'tool') return;
  if (patch?.status) { p.status = patch.status; p.output = patch.output ?? p.output; }
  else if (b) {
    p.status = 'running'; // sigue en segundo plano: aunque un corte la dejara como error, si avanza es que trabaja
    p.output = [`${b.uses} herramienta${b.uses === 1 ? '' : 's'} usada${b.uses === 1 ? '' : 's'}`, b.now ? `Ahora: ${b.now}` : ''].filter(Boolean).join(' · ');
  }
  ctx.emit({ type: 'message.upsert', message: m! });
}

/** Cambia los pasos del subagente `toolId` (en primer o segundo plano) y vuelve a pintar su tarjeta */
function subSteps(ctx: AdapterCtx, toolId: string, fn: (steps: SubStep[]) => void) {
  const s = st(ctx);
  const loc = cardLoc(s, toolId);
  const p = loc ? (loc.m.parts[loc.idx] as any) : undefined;
  if (!p || p.type !== 'tool') return;
  const steps: SubStep[] = p.steps ?? [];
  fn(steps);
  p.steps = steps.slice(-80);
  if (s.bg[toolId]) bgCard(ctx, toolId);
  else ctx.emit({ type: 'message.upsert', message: loc!.m });
}

/** La herramienta `toolId` del mensaje en curso ha quedado en segundo plano como tarea `taskId`: su tarjeta pasa a ser una shell viva */
function shellStart(ctx: AdapterCtx, toolId: string, taskId: string, file?: string) {
  const s = st(ctx);
  if (file) {
    s.shFiles[taskId] = file;
    const ks = Object.keys(s.shFiles);
    if (ks.length > 60) for (const k of ks.slice(0, ks.length - 60)) delete s.shFiles[k];
  }
  if (s.sh[toolId] || !s.msg || s.tools[toolId] == null) return;
  const p = s.msg.parts[s.tools[toolId]] as any;
  if (!p || p.type !== 'tool') return;
  if (p.shell && p.shell.state !== 'running') return;   // ya terminó (el aviso de fin llegó antes)
  s.sh[toolId] = { msg: s.msg, idx: s.tools[toolId], taskId };
  p.shell = p.shell ?? nuevaShell(taskId, p.name);
  p.status = 'running';
  upsert(ctx);
}

/** Aviso de fin de una tarea en segundo plano: su tarjeta pasa a terminada (con código de salida si lo hay) */
function shellFinish(ctx: AdapterCtx, toolId: string, status: string, summary?: string, file?: string) {
  const s = st(ctx);
  const b = s.sh[toolId];
  if (!b) return false;
  delete s.sh[toolId];
  if (file) s.shFiles[b.taskId] = file;
  const p = b.msg.parts[b.idx] as any;
  if (!p || p.type !== 'tool') return true;
  const fin = shellEnd(status, summary);
  p.shell = { ...(p.shell ?? nuevaShell(b.taskId, p.name)), ...fin, endedAt: Date.now() };
  p.status = fin.state === 'failed' ? 'error' : 'done';
  ctx.emit({ type: 'message.upsert', message: b.msg });
  return true;
}

/** «se reinicia a las 14:10» / «se reinicia mañana a las 14:10» (hora de Madrid, como la alerta de la lista) */
function reinicio(raw: string, crudo: string): string {
  const t = horaReinicio(raw);
  if (!t) return `se reinicia ${crudo.trim().replace(/^(\d)/, 'a las $1')}`;
  const c = cuandoVuelve(t);
  return /^\d/.test(c) ? `se reinicia a las ${c}` : `se reinicia ${c.replace(/ (\d+:\d+)$/, ' a las $1')}`;
}

function onSystem(j: any, ctx: AdapterCtx) {
  const s = st(ctx);
  // compactación (la de «/compact» o la automática): tarjeta en el chat con cuánto contexto quedó
  if (j.subtype === 'compact_boundary') {
    const m = j.compact_metadata || {};
    const k = (n: unknown) => typeof n === 'number' ? `${Math.round(n / 1000)}k` : '?';
    addPart(ctx, { type: 'tool', toolId: newId('compact'), name: 'Compact', status: 'done', input: {},
      title: `${m.trigger === 'auto' ? 'Compactó el contexto solo' : 'Contexto compactado'}: ${k(m.pre_tokens)} → ${k(m.post_tokens)} tokens` });
    upsert(ctx);
    return;
  }
  const tid0: string | undefined = j.tool_use_id;
  if (j.subtype === 'task_started' && tid0 && j.task_type === 'local_bash' && j.is_backgrounded && j.task_id) { shellStart(ctx, tid0, String(j.task_id)); return; }
  const shTid = tid0 && s.sh[tid0] ? tid0 : j.task_id ? Object.keys(s.sh).find((k) => s.sh[k].taskId === j.task_id) : undefined;
  if (j.subtype === 'task_notification' && shTid) {
    shellFinish(ctx, shTid, String(j.status || ''), j.summary ? String(j.summary) : undefined, typeof j.output_file === 'string' ? j.output_file : undefined);
    // shell que acaba con error (no la que para Pau: 'stopped'): alerta en la lista
    if (j.status === 'failed') ctx.emit({ type: 'stop', text: j.summary ? String(j.summary) : 'Terminó con error', quien: 'shell' });
    return;
  }
  // un subagente reanudado con SendMessage avisa con el tool_use_id del SendMessage: su tarjeta es la de la llamada Agent original
  const ag = j.task_id ? s.agents[j.task_id] : undefined;
  const tid: string | undefined = ag ? ag.toolId : j.tool_use_id;
  // Reanudado (SendMessage o «continúa» tras un corte): Claude Code a veces avisa con el tool_use_id del SendMessage y a veces
  // con el de la llamada Agent ORIGINAL (23/11: tras un reinicio del proceso). En los dos casos, si su tarjeta no está en el
  // turno en curso ni ya «en marcha», es una reanudación: vuelve a trabajar.
  const reanudado = !!ag && !s.bg[tid ?? ''] && (j.tool_use_id !== ag.toolId || !(s.msg && s.tools[ag.toolId] != null));
  if (j.subtype === 'task_started' && tid && j.task_type === 'local_agent' && ag && reanudado) {
    // le han escrito (Pau desde la app o el agente principal) y vuelve a trabajar: su tarjeta pasa otra vez a «en marcha»
    const p = ag.msg.parts[ag.idx] as any;
    if (!p || p.type !== 'tool') return;
    p.status = 'running';
    s.bg[tid] = { msg: ag.msg, idx: ag.idx, uses: (p.steps ?? []).filter((x: SubStep) => x.kind === 'tool').length, now: 'Leyendo el mensaje' };
    bgCard(ctx, tid);
  } else if (j.subtype === 'task_started' && tid && j.task_type === 'local_agent' && j.is_backgrounded && s.msg && s.tools[tid] != null) {
    s.bg[tid] = { msg: s.msg, idx: s.tools[tid], uses: 0, now: j.description };
    if (j.task_id) conocerAgente(ctx, String(j.task_id), tid);
    bgCard(ctx, tid);
  } else if (j.subtype === 'task_started' && tid && j.task_type === 'local_agent' && j.task_id && s.tools[tid] != null) {
    conocerAgente(ctx, String(j.task_id), tid); // subagente en primer plano: también se le puede escribir
  } else if ((j.subtype === 'task_progress' || (j.subtype === 'task_notification' && /waiting on its own background work/i.test(String(j.summary || '')))) && tid && !s.bg[tid] && ag) {
    // un subagente que se dio por terminado (aviso provisional) sigue trabajando: su tarjeta vuelve a «en marcha»
    const p = ag.msg.parts[ag.idx] as any;
    if (!p || p.type !== 'tool') return;
    p.status = 'running';
    s.bg[tid] = { msg: ag.msg, idx: ag.idx, uses: (p.steps ?? []).filter((x: SubStep) => x.kind === 'tool').length, now: j.subtype === 'task_progress' ? String(j.description || '').replace(/^Running /, '') : 'Esperando a su trabajo en segundo plano' };
    bgCard(ctx, tid);
  } else if (j.subtype === 'task_progress' && tid && s.bg[tid]) {
    s.bg[tid].now = String(j.description || '').replace(/^Running /, '');
    bgCard(ctx, tid);
  } else if (j.subtype === 'task_notification') {
    // aviso de fin de un subagente conocido cuya tarjeta ya no figuraba «en marcha» (estado perdido en un reinicio, o
    // marcado como error por un corte y luego reanudado): se le vuelve a dar de alta para cerrarlo con su resultado real
    if (tid && ag && !s.bg[tid] && !/waiting on its own background work/i.test(String(j.summary || ''))) {
      const p = ag.msg.parts[ag.idx] as any;
      if (p && p.type === 'tool') s.bg[tid] = { msg: ag.msg, idx: ag.idx, uses: (p.steps ?? []).filter((x: SubStep) => x.kind === 'tool').length };
    }
    // 'failed': se paró sin terminar bien (límite, error de la API, shell con error…); 'stopped' lo para Pau o Claude: sin alerta
    const fallo = j.status === 'failed';
    const sum = j.summary ? String(j.summary) : '';
    const esShell = !(tid && s.bg[tid]) && !/^Agent\b/.test(sum);
    if (fallo) ctx.emit({ type: 'stop', text: sum || 'Se paró sin terminar', quien: esShell ? 'shell' : 'subagente' });
    // «is waiting on its own background work»: el subagente NO ha terminado, solo espera a algo suyo (una compilación,
    // una shell…) y volverá a avisar. Se queda «en marcha» con lo último que dijo, sin quitarle la pastilla.
    if (tid && s.bg[tid] && j.status === 'completed' && /waiting on its own background work/i.test(sum)) {
      s.bg[tid].now = 'Esperando a su trabajo en segundo plano';
      bgCard(ctx, tid);
      return;
    }
    if (tid && s.bg[tid]) {
      // en la tarjeta, el mismo motivo corto que la alerta de la lista (y debajo el detalle)
      const mp = fallo ? motivoParada(sum, { account: ctx.chat.account || DEFAULT_ACCOUNT }) : null;
      bgCard(ctx, tid, { status: j.status === 'completed' ? 'done' : 'error', output: mp ? `Parado: ${mp.text}\n\n${sum}` : sum || undefined });
      if (ag) ag.msg = s.bg[tid].msg; // la tarjeta ya terminada (para volver a escribirle)
      delete s.bg[tid];
    }
  }
}

function onStreamEvent(e: any, ctx: AdapterCtx) {
  const s = st(ctx);
  switch (e.type) {
    case 'message_start': {
      autoTurn(ctx);
      const id = e.message?.id;
      if (id) { ensureMsg(ctx); s.blocks[id] = []; s.seen[id] = 0; (s as any).curApi = id; }
      return;
    }
    case 'content_block_start': {
      const api = (s as any).curApi as string;
      if (!api || !s.blocks[api]) return;
      if (s.met && s.met.t0 == null) s.met.t0 = Date.now();
      const b = e.content_block || {};
      let pi = -1;
      if (b.type === 'text') { pi = addPart(ctx, { type: 'text', text: b.text || '' }); upsert(ctx); }
      else if (b.type === 'thinking') pi = -2;
      else if (b.type === 'tool_use' && b.name !== 'AskUserQuestion') {
        pi = addPart(ctx, { type: 'tool', toolId: b.id, name: b.name, title: toolTitle(b.name, {}), input: {}, status: 'running' });
        s.tools[b.id] = pi;
        upsert(ctx);
      }
      s.blocks[api][e.index] = pi;
      return;
    }
    case 'message_delta': {
      // fin de una llamada a la API: sus tokens de salida (incluido lo que piensa) y el tiempo que ha pasado escribiendo
      const n = e.usage?.output_tokens;
      if (s.met && typeof n === 'number' && s.met.t0 != null) {
        s.met.out += n;
        s.met.genMs += Date.now() - s.met.t0;
      }
      if (s.met) s.met.t0 = undefined;
      return;
    }
    case 'content_block_delta': {
      const api = (s as any).curApi as string;
      const arr = api ? s.blocks[api] : undefined;
      if (!arr || !s.msg) return;
      const d = e.delta || {};
      let pi = arr[e.index];
      if (d.type === 'text_delta' && d.text && pi >= 0) {
        const p = s.msg.parts[pi] as any;
        p.text += d.text;
        ctx.emit({ type: 'message.delta', messageId: s.msg.id, partIndex: pi, text: d.text });
      } else if (d.type === 'thinking_delta' && d.thinking) {
        if (pi === -2) { pi = addPart(ctx, { type: 'thinking', text: '' }); arr[e.index] = pi; upsert(ctx); }
        if (pi >= 0) {
          (s.msg.parts[pi] as any).text += d.thinking;
          ctx.emit({ type: 'message.delta', messageId: s.msg.id, partIndex: pi, text: d.thinking });
        }
      }
      return;
    }
  }
}

function onAssistant(j: any, ctx: AdapterCtx) {
  const s = st(ctx);
  if (j.parent_tool_use_id) {
    // reanudado: sus mensajes traen el id del SendMessage; su agent_id (o el alias guardado) lleva a la tarjeta original
    const padre = (typeof j.agent_id === 'string' && s.agents[j.agent_id]?.toolId) || s.alias?.[j.parent_tool_use_id] || j.parent_tool_use_id;
    // mensajes de un subagente: van como pasos dentro de su tarjeta (se ve cómo trabaja)
    const content = Array.isArray(j.message?.content) ? j.message.content : [];
    const pasos: SubStep[] = [];
    for (const x of content) {
      if (x?.type === 'tool_use') pasos.push({ id: x.id, kind: 'tool', title: toolTitle(x.name, x.input), status: 'running' });
      else if (x?.type === 'text' && x.text?.trim()) pasos.push({ kind: 'text', title: clip(x.text.trim(), 4000) });
    }
    if (!pasos.length) return;
    const b = s.bg[padre];
    const usos = pasos.filter((p) => p.kind === 'tool');
    if (b && usos.length) { b.uses += usos.length; b.now = usos[usos.length - 1].title; }
    subSteps(ctx, padre, (steps) => { steps.push(...pasos); });
    return;
  }
  // aviso sintético del propio Claude Code (p. ej. «You've hit your limit»): ya sale como error claro en el `result`
  if (j.message?.model === '<synthetic>' && /limit/i.test(JSON.stringify(j.message?.content ?? ''))) return;
  autoTurn(ctx);
  const m = ensureMsg(ctx);
  const api = j.message?.id || 'x';
  const content = Array.isArray(j.message?.content) ? j.message.content : [];
  const arr = s.blocks[api] || (s.blocks[api] = []);
  for (const b of content) {
    const idx = (s.seen[api] = (s.seen[api] ?? 0) + 1) - 1;
    let pi = arr[idx];
    if (b.type === 'text') {
      if (pi >= 0 && m.parts[pi]?.type === 'text') (m.parts[pi] as any).text = b.text;
      else if (b.text) arr[idx] = addPart(ctx, { type: 'text', text: b.text });
    } else if (b.type === 'thinking') {
      if (pi >= 0 && m.parts[pi]?.type === 'thinking') (m.parts[pi] as any).text = b.thinking || (m.parts[pi] as any).text;
      else if (b.thinking) arr[idx] = addPart(ctx, { type: 'thinking', text: b.thinking });
    } else if (b.type === 'tool_use') {
      if (b.name === 'AskUserQuestion') { arr[idx] = -1; continue; }
      const existing = s.tools[b.id];
      const i = existing ?? (pi >= 0 ? pi : undefined);
      if (i != null && m.parts[i]?.type === 'tool') {
        const p = m.parts[i] as any;
        p.input = slimInput(b.input);
        p.title = toolTitle(b.name, b.input);
      } else {
        const ni = addPart(ctx, { type: 'tool', toolId: b.id, name: b.name, title: toolTitle(b.name, b.input), input: slimInput(b.input), status: 'running' });
        s.tools[b.id] = ni; arr[idx] = ni;
      }
      if (b.name === 'SendMessage') mensajeEnTarjeta(ctx, b);
    }
  }
  upsert(ctx);
}

/** SendMessage a un subagente conocido: el mensaje sale en su tarjeta («Tú» si lo escribió Pau desde la app, «Claude» si no) */
function mensajeEnTarjeta(ctx: AdapterCtx, b: any) {
  const s = st(ctx);
  const to = typeof b.input?.to === 'string' ? b.input.to : '';
  const ag = s.agents[to];
  const texto = typeof b.input?.message === 'string' ? b.input.message : typeof b.input?.content === 'string' ? b.input.content : '';
  if (ag && typeof b.id === 'string') {
    // lo que haga el subagente reanudado llegará con este id (parent_tool_use_id): que vaya a su tarjeta
    s.alias![b.id] = ag.toolId;
    const ks = Object.keys(s.alias!);
    for (const k of ks.slice(0, Math.max(0, ks.length - 60))) delete s.alias![k];
  }
  if (!ag || !texto.trim()) return;
  const i = s.paraSub.indexOf(to);
  const from = i >= 0 ? 'pau' : 'claude';
  if (i >= 0) s.paraSub.splice(i, 1);
  subSteps(ctx, ag.toolId, (steps) => { if (!steps.some((x) => x.id === b.id)) steps.push({ id: b.id, kind: 'msg', title: clip(texto.trim(), 4000), from }); });
}

function onUser(j: any, ctx: AdapterCtx) {
  const s = st(ctx);
  if (j.parent_tool_use_id) {
    const res = (Array.isArray(j.message?.content) ? j.message.content : []).filter((b: any) => b?.type === 'tool_result');
    if (res.length) subSteps(ctx, (typeof j.agent_id === 'string' && s.agents[j.agent_id]?.toolId) || s.alias?.[j.parent_tool_use_id] || j.parent_tool_use_id, (steps) => {
      for (const r of res) { const p = steps.find((x) => x.id === r.tool_use_id); if (p) p.status = r.is_error ? 'error' : 'done'; }
    });
    return;
  }
  if (j.isReplay) {
    // eco de un mensaje nuestro: Claude lo acaba de leer. Si estaba en cola, lo que responda va en un mensaje nuevo, debajo.
    const qi = j.uuid ? s.queue.indexOf(j.uuid) : -1;
    if (qi < 0) return;
    s.queue.splice(qi, 1);
    if (s.msg) {
      for (const p of s.msg.parts) if (p.type === 'tool' && p.status === 'running' && !s.bg[p.toolId] && !s.sh[p.toolId]) p.status = 'done';
      upsert(ctx);
      s.msg = null;
    }
    ctx.emit({ type: 'user.delivered', messageId: j.uuid });
    return;
  }
  const c = j.message?.content;
  // salida de un comando local de Claude Code (/context, /cost, /config…): se enseña como respuesta
  if (typeof c === 'string' && /^<local-command-std(out|err)>/.test(c.trimStart())) {
    const txt = c.replace(/<\/?local-command-std(out|err)>/g, '').replace(/\x1b\[[0-9;]*m/g, '').trim();
    if (txt && !/^Compacted\b/.test(txt)) { addPart(ctx, { type: 'text', text: txt }); upsert(ctx); }
    return;
  }
  if (!Array.isArray(c) || !s.msg) return;
  const agentId = j.tool_use_result?.agentId;
  if (typeof agentId === 'string') {
    const r = c.find((b: any) => b?.type === 'tool_result');
    if (r) conocerAgente(ctx, agentId, r.tool_use_id);
  }
  let changed = false;
  for (const b of c) {
    if (b?.type !== 'tool_result') continue;
    const i = s.tools[b.tool_use_id];
    if (i == null) continue;
    const p = s.msg.parts[i] as any;
    if (!p || p.type !== 'tool') continue;
    if (s.bg[b.tool_use_id]) continue; // subagente en segundo plano: sigue «en marcha» hasta su aviso de fin
    const txt = toolResultText(b.content);
    const task = !b.is_error && /^(Bash|Monitor)$/.test(p.name) ? bgTaskId(txt) : undefined;
    if (task) {
      // shell en segundo plano: sigue «en marcha» hasta su aviso de fin (task_notification)
      p.output = txt;
      shellStart(ctx, b.tool_use_id, task, outputFile(txt));
      changed = true;
      continue;
    }
    p.output = txt;
    p.status = b.is_error ? 'error' : 'done';
    // subagente en primer plano que se para por la API (límite, error…): alerta en la lista como los de segundo plano
    if (b.is_error && (p.name === 'Agent' || p.name === 'Task') && /terminated early|api error|hit your .{0,20}limit|rate_limit|overloaded/i.test(p.output || '')) {
      ctx.emit({ type: 'stop', text: p.output, quien: 'subagente' });
    }
    changed = true;
  }
  if (changed) upsert(ctx);
}

function onControlRequest(j: any, ctx: AdapterCtx) {
  const s = st(ctx);
  const r = j.request || {};
  if (r.subtype !== 'can_use_tool') {
    controlError(ctx, j.request_id, `Jarvis Chats no soporta ${r.subtype}`);
    return;
  }
  // Modo sin permisos: Claude va en bypassPermissions y solo debería preguntar por AskUserQuestion,
  // pero si aun así llega una petición de permiso (p. ej. ficheros protegidos), se aprueba sola y sin tarjeta.
  if (SIN_PERMISOS && r.tool_name !== 'AskUserQuestion') {
    controlResponse(ctx, j.request_id, { behavior: 'allow', updatedInput: r.input ?? {} });
    return;
  }
  const m = ensureMsg(ctx);
  if (r.tool_name === 'AskUserQuestion') {
    const qs = (r.input?.questions || []).map((q: any) => ({
      question: String(q.question ?? ''), header: q.header, multiSelect: !!q.multiSelect,
      options: (q.options || []).map((o: any) => ({ label: String(o.label ?? ''), description: o.description })),
    }));
    const pi = addPart(ctx, { type: 'question', requestId: j.request_id, questions: qs, status: 'pending' });
    s.pending[j.request_id] = { kind: 'question', tool: r.tool_name, input: r.input, msgId: m.id, partIndex: pi };
  } else {
    const { detail, diff } = permissionDetail(r.tool_name, r.input);
    const pi = addPart(ctx, {
      type: 'permission', requestId: j.request_id, tool: r.tool_name,
      title: permissionTitle(r.tool_name, r.input),
      ...(detail ? { detail } : {}), ...(diff ? { diff } : {}), status: 'pending',
    });
    s.pending[j.request_id] = { kind: 'permission', tool: r.tool_name, input: r.input, suggestions: r.permission_suggestions, msgId: m.id, partIndex: pi };
  }
  upsert(ctx);
  refreshStatus(ctx);
}

function resolvePart(ctx: AdapterCtx, p: Pending, patch: Record<string, unknown>) {
  const m = st(ctx).msg;
  if (m && m.id === p.msgId && m.parts[p.partIndex]) {
    Object.assign(m.parts[p.partIndex], patch);
    upsert(ctx);
  }
}

/** Fuerza destino «session» en las sugerencias: nunca escribir ficheros de settings. */
function sessionOnly(sugs: any[] | undefined, tool: string): any[] {
  const list = Array.isArray(sugs) && sugs.length ? sugs : [{ type: 'addRules', rules: [{ toolName: tool }], behavior: 'allow' }];
  return list.map((x) => ({ ...x, destination: 'session' }));
}

// ---- Adjuntar documentos (PDF / texto plano) a un mensaje de usuario ----
// `claude -p --input-format stream-json` acepta el `content` de la Messages API de Anthropic:
// un string simple (como hasta ahora) o un array de content-blocks. Un PDF va como content-block
// `document` con `source: {type:'base64', media_type:'application/pdf', data}`; un fichero de texto
// (.txt/.md/.csv…) no necesita block especial, basta con mandarlo como texto normal antes del mensaje
// del usuario, para que Claude lo lea como contexto.
function buildContent(
  text: string,
  images?: { mime: string; dataBase64: string }[],
  documents?: DocumentAttachment[],
): string | Array<Record<string, unknown>> {
  if (!images?.length && !documents?.length) return text; // sin adjuntos: igual que antes (string simple)
  const blocks: Array<Record<string, unknown>> = [];
  for (const im of images ?? []) {
    blocks.push({ type: 'image', source: { type: 'base64', media_type: im.mime, data: im.dataBase64 } });
  }
  for (const d of documents ?? []) {
    if (d.mime === 'application/pdf') {
      blocks.push({ type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: d.dataBase64OrText } });
    } else {
      blocks.push({ type: 'text', text: `${d.name}:\n\n${d.dataBase64OrText}` });
    }
  }
  if (text.trim() || blocks.length === 0) blocks.push({ type: 'text', text });
  return blocks;
}

export const claudeAdapter: AgentAdapter = {
  kind: 'claude',

  async listTargets(): Promise<AgentTarget[]> {
    return claudeAccounts().map((a) => ({ id: `claude:${a.name}`, kind: 'claude', label: `Claude · ${a.name}`, models: CLAUDE_MODELS }));
  },

  command(chat: ChatRecord): LaunchSpec {
    const acc = accountByName(chat.account);
    // --replay-user-messages: Claude devuelve cada mensaje nuestro en el momento en que lo lee (cola real, como en la terminal)
    const args = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose',
      '--include-partial-messages', '--replay-user-messages', '--permission-prompt-tool', 'stdio'];
    // Sin permisos: bypassPermissions (equivale a --dangerously-skip-permissions). AskUserQuestion sigue
    // llegando por can_use_tool en el stdio (probado con claude 2.1.251), así que las preguntas funcionan.
    if (SIN_PERMISOS) args.push('--permission-mode', 'bypassPermissions');
    if (chat.nativeId) args.push('--resume', chat.nativeId);
    if (chat.model && chat.model !== 'default') args.push('--model', chat.model);
    const avisoCwd = chat.cwdAway ? ' ' + instruccionCwdAway(chat.cwdAway) : '';
    args.push('--append-system-prompt', SYSTEM_PROMPT + ' ' + instruccionSalida(chat.id) + ' ' + instruccionMovil() + ' ' + instruccionEquipo() + avisoCwd);
    // JC_APP avisa al mod jarvis-grupo (Personal/Trabajo) de que esto lo lanza la app: ya elige grupo
    // al crear el chat, así que el mod no debe volver a preguntarlo dentro de la conversación.
    const env: Record<string, string> = { DISABLE_AUTOUPDATER: '1', JC_APP: '1', JC_CHAT_ID: chat.id };
    if (!acc.isDefault) env.CLAUDE_CONFIG_DIR = acc.dir;
    // cuenta con setup-token (claude setup-token): el token va en <cuenta>/token y entra como CLAUDE_CODE_OAUTH_TOKEN
    try { const t = fs.readFileSync(path.join(acc.dir, 'token'), 'utf8').trim(); if (t) env.CLAUDE_CODE_OAUTH_TOKEN = t; } catch {}
    // salida a internet: lo de Anthropic por los proxies de Decodo (rotan si Cloudflare bloquea), ver salida.ts
    Object.assign(env, envSalida());
    return { cmd: CLAUDE_BIN, args, env, cwd: chat.cwd || HOME };
  },

  onStart(ctx: AdapterCtx) {
    const s = st(ctx);
    ctx.write(JSON.stringify({ type: 'control_request', request_id: `jc-init-${++s.reqSeq}`, request: { subtype: 'initialize' } }));
  },

  onOutput(line: string, ctx: AdapterCtx) {
    let j: any;
    try { j = JSON.parse(line); } catch { return; }
    switch (j.type) {
      case 'stream_event': if (!j.parent_tool_use_id) onStreamEvent(j.event || {}, ctx); return;
      case 'assistant': onAssistant(j, ctx); return;
      case 'user': onUser(j, ctx); return;
      case 'control_request': onControlRequest(j, ctx); return;
      case 'control_response': {
        const r = j.response || {};
        // respuesta al initialize del arranque: trae los comandos de barra y skills (desplegable del compositor)
        if (typeof r.request_id === 'string' && r.request_id.startsWith('jc-init-') && r.subtype === 'success') guardarComandosClaude(ctx.chat.account || DEFAULT_ACCOUNT, r.response?.commands);
        const w = waiters.get(r.request_id);
        if (!w) return;
        waiters.delete(r.request_id); clearTimeout(w.timer);
        if (r.subtype === 'success') w.resolve(r.response ?? {});
        else w.reject(new Error(String(r.error || 'Claude rechazó la petición')));
        return;
      }
      case 'control_cancel_request': {
        const s = st(ctx);
        const p = s.pending[j.request_id];
        if (p) {
          delete s.pending[j.request_id];
          resolvePart(ctx, p, p.kind === 'question' ? { status: 'answered' } : { status: 'denied' });
          refreshStatus(ctx);
        }
        return;
      }
      case 'system':
        if (j.subtype === 'init' && j.session_id) ctx.setNativeId(j.session_id);
        else onSystem(j, ctx);
        return;
      case 'result': {
        const s = st(ctx);
        // cancelar lo que quedara pendiente
        for (const [id, p] of Object.entries(s.pending)) { delete s.pending[id]; resolvePart(ctx, p, p.kind === 'question' ? { status: 'answered' } : { status: 'denied' }); }
        let err: string | undefined;
        if (j.is_error || (j.subtype && j.subtype !== 'success')) {
          const raw = j.result || (Array.isArray(j.errors) ? j.errors.join('\n') : '') || j.subtype || 'error';
          const lim = String(raw).match(/hit your (5-hour|weekly|daily|[\w-]+) limit.*?resets ([^·\n]+)/i);
          err = /interrupt|aborted/i.test(String(raw) + (j.terminal_reason || '')) ? 'Interrumpido.'
            : lim ? `La cuenta ${ctx.chat.account || DEFAULT_ACCOUNT} ha llegado a su límite ${/week/i.test(lim[1]) ? 'semanal' : /5-hour/i.test(lim[1]) ? 'de 5 horas' : lim[1]}; ${reinicio(String(raw), lim[2])}. Puedes cambiar de cuenta tocando el modelo, arriba.`
              : `Claude terminó con error: ${clip(String(raw), 500)}`;
        }
        if (j.session_id) ctx.setNativeId(j.session_id);
        // Cloudflare corta a ratos la conexión del servidor con la API (403 «Attention Required»): no es un fallo de la cuenta.
        // Se reintenta solo, sin enseñar el error, con esperas crecientes; el turno sigue «trabajando». Si fallan todos, se avisa.
        const rawErr = String(j.result || '');
        if (err && err !== 'Interrumpido.' && (j.api_error_status === 403 || /\b403\b/.test(rawErr)) && /attention required|cloudflare/i.test(rawErr)) {
          const n = (s.cf ?? 0) + 1;
          const esperas = [15, 30, 60, 120];
          if (n <= esperas.length) {
            s.cf = n;
            bloqueoCloudflare(ctx.chat.id);   // el reintento ya sale por otro proxy de Decodo
            console.log(`[claude] ${ctx.chat.id}: bloqueo de Cloudflare; reintento ${n}/${esperas.length} en ${esperas[n - 1]} s`);
            setTimeout(() => {
              if (st(ctx).cf !== n || st(ctx).turns === 0) return;   // ya se reintentó, se paró o se interrumpió
              try {
                ctx.write(JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'text', text: 'Continúa exactamente donde lo dejaste: tu última respuesta no llegó por un corte temporal de la conexión (bloqueo de Cloudflare). No lo menciones.' }] } }));
              } catch { s.cf = undefined; finishTurn(ctx, 'Claude no pudo reintentar tras un bloqueo temporal de Cloudflare. Vuelve a enviar el mensaje en un minuto.'); }
            }, esperas[n - 1] * 1000);
            return;
          }
          s.cf = undefined;
          finishTurn(ctx, `Cloudflare está bloqueando la conexión del servidor con Claude (403 «Attention Required»); lo he reintentado ${esperas.length} veces en unos 4 min. No es tu cuenta: vuelve a enviar el mensaje en unos minutos.`);
          return;
        }
        s.cf = undefined;
        finishTurn(ctx, err, typeof j.duration_ms === 'number' ? j.duration_ms : undefined);
        return;
      }
    }
  },

  sendUserMessage(text: string, ctx: AdapterCtx, images?: { mime: string; dataBase64: string }[], documents?: DocumentAttachment[], uuid?: string) {
    const s = st(ctx);
    if (s.turns === 0) s.msg = null;
    s.turns = Math.max(1, s.turns);
    if (uuid) s.queue.push(uuid);
    const sub = leerMensajeASubagente(text);
    if (sub) s.paraSub = [...s.paraSub.filter((x) => x !== sub.agentId), sub.agentId];
    // el título del chat nuevo lo pone chats.ts (provisional sin la etiqueta «[Le hablo desde…]» + nombre generado por IA)
    ctx.write(JSON.stringify({ type: 'user', ...(uuid ? { uuid } : {}), message: { role: 'user', content: buildContent(text, images, documents) } }));
    refreshStatus(ctx);
  },

  background(ctx) {
    const s = st(ctx);
    return Object.keys(s.bg).length + Object.keys(s.sh).length;
  },

  async stopTask(taskId, ctx) {
    await controlCall(ctx, { subtype: 'stop_task', task_id: taskId }, 15_000);
  },

  async sideQuestion(question, history, ctx) {
    const r = await controlCall(ctx, { subtype: 'side_question', question, history }, 180_000);
    if (typeof r.response !== 'string' || !r.response.trim()) throw new Error('Claude no ha dado respuesta');
    return r.response;
  },

  async rewind(uuid, ctx) {
    const r = await controlCall(ctx, { subtype: 'rewind_conversation', target_message_uuid: uuid }, 60_000);
    if (!r.rewound) throw new Error(`No se pudo volver a ese mensaje${r.cause ? ` (${r.cause})` : ''}`);
    return { prefillText: typeof r.prefillText === 'string' ? r.prefillText : undefined };
  },

  respondPermission(requestId, decision, ctx) {
    const s = st(ctx);
    const p = s.pending[requestId];
    if (!p || p.kind !== 'permission') return;
    delete s.pending[requestId];
    if (decision === 'deny') {
      controlResponse(ctx, requestId, { behavior: 'deny', message: 'Pau ha denegado este permiso desde Jarvis Chats.' });
    } else {
      const resp: any = { behavior: 'allow', updatedInput: p.input };
      if (decision === 'allow_always') resp.updatedPermissions = sessionOnly(p.suggestions, p.tool);
      controlResponse(ctx, requestId, resp);
    }
    resolvePart(ctx, p, { status: decision === 'deny' ? 'denied' : 'allowed' });
    refreshStatus(ctx);
  },

  respondQuestion(requestId, answers, ctx) {
    const s = st(ctx);
    const p = s.pending[requestId];
    if (!p || p.kind !== 'question') return;
    delete s.pending[requestId];
    controlResponse(ctx, requestId, { behavior: 'allow', updatedInput: { ...p.input, answers } });
    resolvePart(ctx, p, { status: 'answered', answers });
    refreshStatus(ctx);
  },

  interrupt(ctx: AdapterCtx) {
    const s = st(ctx);
    // esperando para reintentar tras un bloqueo de Cloudflare: Claude no está haciendo nada, así que se cierra el turno aquí
    if (s.cf) { s.cf = undefined; finishTurn(ctx, 'Interrumpido.'); return; }
    for (const [id, p] of Object.entries(s.pending)) {
      delete s.pending[id];
      controlResponse(ctx, id, { behavior: 'deny', message: 'Interrumpido por Pau.', interrupt: true });
      resolvePart(ctx, p, p.kind === 'question' ? { status: 'answered' } : { status: 'denied' });
    }
    ctx.write(JSON.stringify({ type: 'control_request', request_id: `jc-int-${++s.reqSeq}`, request: { subtype: 'interrupt' } }));
  },

  async loadHistory(chat: ChatRecord): Promise<Message[]> {
    if (!chat.nativeId) return [];
    const f = findTranscript(chat.account, chat.nativeId);
    return f ? parseTranscript(f) : [];
  },
};

/** El chat tiene turnos en curso o preguntas/permisos pendientes (no se puede cerrar). */
export function claudeBusy(state: Record<string, unknown>): boolean {
  const s = state as unknown as CState;
  return !!s && ((s.turns ?? 0) > 0 || Object.keys(s.pending || {}).length > 0);
}

export default claudeAdapter;
