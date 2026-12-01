// Reconstrucción de mensajes a partir de un .jsonl nativo de Claude Code.
import { quitarEtiquetaEquipo } from '../equipo.ts';
import fs from 'node:fs';
import readline from 'node:readline';
import type { Message, Part } from '../../../shared/types.ts';
import { toolTitle, slimInput, toolResultText } from './claude-tools.ts';
import { bgTaskId, nuevaShell, shellEnd } from './claude-shells.ts';

const SKIP_TYPES = /^\{"type":"(api-request|api-request-blob|api-request-shape|attachment|file-history|atis-latch|mode|permission-mode|session-owner|queue-operation|tools-used|last-prompt|cost-state|frame-link|artifact-|agent-name|bridge-session|continued-in)/;

/** Texto de usuario que no es un mensaje «de verdad» (comandos locales, recordatorios…). */
export function isNoiseUserText(t: string): boolean {
  const s = t.trimStart();
  return (
    s.startsWith('<local-command') ||
    s.startsWith('<command-message>') ||
    s.startsWith('<system-reminder>') ||
    s.startsWith('<task-notification>') ||
    s.startsWith('[Request interrupted') ||
    s.startsWith('Caveat: The messages below') ||
    s.startsWith('<bash-stdout>') || s.startsWith('<bash-stderr>')
  );
}

/** «<command-name>/foo</command-name>…» -> «/foo args» */
export function cleanUserText(t: string): string {
  const m = t.match(/<command-name>([^<]*)<\/command-name>/);
  if (m) {
    const args = t.match(/<command-args>([\s\S]*?)<\/command-args>/)?.[1]?.trim();
    return [m[1].trim(), args].filter(Boolean).join(' ');
  }
  return quitarEtiquetaEquipo(t.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '').trim()).trim();
}

const cache = new Map<string, { key: string; msgs: Message[] }>();

/**
 * Lee el transcript hasta `upto` bytes (si se da) y devuelve los mensajes.
 * Agrupa todo lo del asistente entre dos mensajes de usuario en un único Message.
 */
export async function parseTranscript(file: string, upto?: number): Promise<Message[]> {
  let st: fs.Stats;
  try { st = fs.statSync(file); } catch { return []; }
  const end = upto != null ? Math.min(upto, st.size) : st.size;
  const key = `${st.mtimeMs}:${end}`;
  const hit = cache.get(file);
  if (hit && hit.key === key) return hit.msgs;
  if (end <= 0) return [];

  const msgs: Message[] = [];
  let cur: Message | null = null; // mensaje del asistente en curso
  const toolPos = new Map<string, { m: Message; i: number }>();
  const qPos = new Map<string, { m: Message; i: number }>();
  const agentPos = new Map<string, { m: Message; i: number }>(); // agentId -> tarjeta de su llamada Agent
  const bgVivos = new Set<string>(); // toolIds de subagentes en segundo plano aún sin aviso de fin

  const rl = readline.createInterface({ input: fs.createReadStream(file, { start: 0, end: end - 1, encoding: 'utf8' }), crlfDelay: Infinity });
  for await (const line of rl) {
    if (!line || SKIP_TYPES.test(line)) continue;
    let j: any;
    try { j = JSON.parse(line); } catch { continue; }
    if (j.isSidechain) continue;
    const ts = j.timestamp ? Date.parse(j.timestamp) : 0;
    if (j.type === 'user') {
      if (j.isMeta || j.isCompactSummary) continue;
      const c = j.message?.content;
      const texts: string[] = [];
      // aviso de fin de una shell en segundo plano: actualiza su tarjeta
      const aviso = typeof c === 'string' && c.startsWith('<task-notification>') ? c : Array.isArray(c) ? c.find((b: any) => typeof b?.text === 'string' && b.text.startsWith('<task-notification>'))?.text : undefined;
      if (aviso) {
        const tag = (n: string) => aviso.match(new RegExp(`<${n}>([\\s\\S]*?)</${n}>`))?.[1];
        const pos = toolPos.get(tag('tool-use-id') ?? '');
        const p = pos?.m.parts[pos.i] as Extract<Part, { type: 'tool' }> | undefined;
        const status = tag('status');
        if (p?.shell && status) {
          const fin = shellEnd(status, tag('summary'));
          p.shell = { ...p.shell, ...fin, endedAt: ts || undefined };
          p.status = fin.state === 'failed' ? 'error' : 'done';
        }
        // subagente en segundo plano: su tarjeta (la de la llamada Agent original) se cierra con el resultado real.
        // El aviso puede traer el tool-use-id del SendMessage que lo reanudó: se busca también por task-id (= agentId).
        const ag = (p && /^(Agent|Task)$/.test(p.name) ? pos : undefined) ?? agentPos.get(tag('task-id') ?? '');
        const pa = ag?.m.parts[ag.i] as Extract<Part, { type: 'tool' }> | undefined;
        if (pa && status && !/waiting on its own background work/i.test(tag('summary') ?? '')) {
          pa.status = status === 'completed' ? 'done' : status === 'stopped' || status === 'killed' ? 'done' : 'error';
          const res = tag('result')?.trim();
          pa.output = res || tag('summary') || pa.output;
          bgVivos.delete(pa.toolId);
        }
      }
      if (typeof c === 'string') texts.push(c);
      else if (Array.isArray(c)) {
        for (const b of c) {
          if (b?.type === 'text' && typeof b.text === 'string') texts.push(b.text);
          else if (b?.type === 'tool_result') {
            const qp = qPos.get(b.tool_use_id);
            const ans = j.toolUseResult?.answers ?? j.tool_use_result?.answers;
            if (qp && ans && typeof ans === 'object') (qp.m.parts[qp.i] as Extract<Part, { type: 'question' }>).answers = ans;
            const pos = toolPos.get(b.tool_use_id);
            if (pos) {
              const p = pos.m.parts[pos.i] as Extract<Part, { type: 'tool' }>;
              p.output = toolResultText(b.content);
              p.status = b.is_error ? 'error' : 'done';
              const task = !b.is_error && /^(Bash|Monitor)$/.test(p.name) ? bgTaskId(p.output) : undefined;
              if (task) { p.shell = nuevaShell(task, p.name, ts || Date.now()); p.status = 'running'; }
              const agentId = j.toolUseResult?.agentId ?? j.tool_use_result?.agentId;
              if (typeof agentId === 'string' && /^(Agent|Task)$/.test(p.name)) { p.agentId = agentId; agentPos.set(agentId, pos); }
              // subagente en segundo plano: la herramienta contesta al momento, pero sigue trabajando hasta su <task-notification>
              if (!b.is_error && /^(Agent|Task)$/.test(p.name) && ((p.input as any)?.run_in_background === true || /^Async agent launched/i.test(p.output ?? ''))) {
                p.status = 'running';
                bgVivos.add(p.toolId);
              }
              // SendMessage a un subagente conocido (o «Resuming agent …»): su tarjeta vuelve a «en marcha» hasta su próximo aviso
              if (!b.is_error && p.name === 'SendMessage') {
                const to = String((p.input as any)?.to ?? '');
                const ag = agentPos.get(to) ?? agentPos.get(p.output?.match(/Resuming agent ([A-Za-z0-9_-]+)/)?.[1] ?? '');
                const pa = ag?.m.parts[ag.i] as Extract<Part, { type: 'tool' }> | undefined;
                if (pa && /Resuming agent|resumedAgentId/i.test(p.output ?? '')) { pa.status = 'running'; bgVivos.add(pa.toolId); }
              }
            }
          } else if (b?.type === 'image') texts.push('[imagen]');
        }
      }
      const text = texts.filter((t) => !isNoiseUserText(t)).map(cleanUserText).filter(Boolean).join('\n\n');
      if (!text) continue;
      cur = null;
      msgs.push({ id: j.uuid || `u${msgs.length}`, role: 'user', createdAt: ts, parts: [{ type: 'text', text }] });
    } else if (j.type === 'assistant') {
      const content = j.message?.content;
      if (!Array.isArray(content)) continue;
      if (!cur) {
        cur = { id: j.uuid || `a${msgs.length}`, role: 'assistant', createdAt: ts, parts: [] };
        msgs.push(cur);
      }
      for (const b of content) {
        if (b?.type === 'text' && b.text) {
          // los bloques de texto de un mismo mensaje de la API llegan en líneas separadas
          cur.parts.push({ type: 'text', text: b.text });
        } else if (b?.type === 'thinking' && b.thinking) {
          cur.parts.push({ type: 'thinking', text: b.thinking });
        } else if (b?.type === 'tool_use') {
          if (b.name === 'AskUserQuestion') {
            cur.parts.push({ type: 'question', requestId: b.id, questions: b.input?.questions || [], status: 'answered' });
            qPos.set(b.id, { m: cur, i: cur.parts.length - 1 });
            continue;
          }
          cur.parts.push({ type: 'tool', toolId: b.id, name: b.name, title: toolTitle(b.name, b.input), input: slimInput(b.input), status: 'running' });
          toolPos.set(b.id, { m: cur, i: cur.parts.length - 1 });
        }
      }
    } else if (j.type === 'system' && j.subtype === 'compact_boundary') {
      // compactación (/compact o automática): la misma tarjeta que en vivo
      const m = j.compactMetadata || j.compact_metadata || {};
      const k = (n: unknown) => typeof n === 'number' ? `${Math.round(n / 1000)}k` : '?';
      const title = `${m.trigger === 'auto' ? 'Compactó el contexto solo' : 'Contexto compactado'}: ${k(m.preTokens ?? m.pre_tokens)} → ${k(m.postTokens ?? m.post_tokens)} tokens`;
      if (!cur) { cur = { id: j.uuid || `a${msgs.length}`, role: 'assistant', createdAt: ts, parts: [] }; msgs.push(cur); }
      cur.parts.push({ type: 'tool', toolId: j.uuid || `compact${msgs.length}`, name: 'Compact', title, input: {}, status: 'done' });
    } else if (j.type === 'system' && j.subtype === 'api_error' && j.content) {
      // errores de API visibles
      if (cur) cur.parts.push({ type: 'error', text: String(j.content) });
    }
  }
  // herramientas sin resultado se dan por terminadas (la conversación ya no está viva)
  for (const { m, i } of toolPos.values()) {
    const p = m.parts[i] as Extract<Part, { type: 'tool' }>;
    // subagente en segundo plano sin aviso de fin: si el fichero sigue vivo (escrito hace <15 min) sigue trabajando
    if (p.status === 'running' && bgVivos.has(p.toolId) && Date.now() - st.mtimeMs < 15 * 60_000) continue;
    if (p.status === 'running') p.status = 'done';
    if (p.shell?.state === 'running') p.shell = { ...p.shell, state: 'stopped', summary: 'Sin aviso de fin en el historial (la sesión se cerró antes o sigue en otro equipo)' };
  }
  const out = msgs.filter((m) => m.parts.length > 0);
  cache.set(file, { key, msgs: out });
  if (cache.size > 4) cache.delete(cache.keys().next().value!);
  return out;
}
