// Títulos legibles en español para las herramientas de Claude Code.
import path from 'node:path';
import { clip, oneLine } from '../util.ts';

const base = (p: unknown) => (typeof p === 'string' && p ? path.basename(p) : 'un fichero');
const q = (s: unknown, n = 60) => clip(oneLine(String(s ?? '')), n);

export function toolTitle(name: string, input: any): string {
  const i = input || {};
  switch (name) {
    case 'Read': return `Leyó ${base(i.file_path)}`;
    case 'Write': return `Escribió ${base(i.file_path)}`;
    case 'Edit': case 'MultiEdit': return `Editó ${base(i.file_path)}`;
    case 'NotebookEdit': return `Editó ${base(i.notebook_path)}`;
    case 'Bash': return `Ejecutó \`${q(i.command)}\``;
    case 'BashOutput': case 'TaskOutput': return 'Miró la salida de una tarea';
    case 'KillShell': case 'KillBash': case 'TaskStop': return 'Paró una tarea';
    case 'Grep': return `Buscó «${q(i.pattern, 40)}»`;
    case 'Glob': return `Buscó ficheros ${q(i.pattern, 40)}`;
    case 'LS': return `Listó ${base(i.path)}`;
    case 'WebFetch': { let h = ''; try { h = new URL(i.url).host; } catch { h = q(i.url, 40); } return `Abrió ${h}`; }
    case 'WebSearch': return `Buscó en la web «${q(i.query, 50)}»`;
    case 'Task': case 'Agent': return `Lanzó un agente: ${q(i.description || i.prompt, 50)}`;
    case 'SendMessage': return `Escribió a un subagente: ${q(i.message ?? i.content ?? i.summary, 50)}`;
    case 'TodoWrite': case 'TaskCreate': case 'TaskUpdate': return 'Actualizó la lista de tareas';
    case 'TaskList': case 'TaskGet': return 'Miró la lista de tareas';
    case 'Skill': return `Usó la habilidad ${q(i.skill || i.name, 40)}`;
    case 'ToolSearch': return 'Cargó herramientas';
    case 'AskUserQuestion': return 'Te hizo una pregunta';
    case 'ExitPlanMode': return 'Propuso un plan';
    case 'EnterPlanMode': return 'Entró en modo plan';
    case 'Monitor': return 'Vigiló un proceso';
    default:
      if (name.startsWith('mcp__')) {
        const parts = name.split('__');
        return `Usó ${parts.slice(2).join(' ') || name} (${parts[1]})`;
      }
      return `Usó ${name}`;
  }
}

/** Título de la tarjeta de permiso («Quiere …»). */
export function permissionTitle(name: string, input: any): string {
  const i = input || {};
  switch (name) {
    case 'Bash': return `Quiere ejecutar \`${q(i.command, 80)}\``;
    case 'Write': return `Quiere escribir ${base(i.file_path)}`;
    case 'Edit': case 'MultiEdit': return `Quiere editar ${base(i.file_path)}`;
    case 'NotebookEdit': return `Quiere editar ${base(i.notebook_path)}`;
    case 'Read': return `Quiere leer ${base(i.file_path)}`;
    case 'WebFetch': return `Quiere abrir ${q(i.url, 60)}`;
    case 'WebSearch': return `Quiere buscar en la web «${q(i.query, 50)}»`;
    case 'ExitPlanMode': return 'Propone este plan';
    default: return `Quiere usar ${toolTitle(name, input).replace(/^Usó /, '')}`;
  }
}

/** Detalle y diff para la tarjeta de permiso. */
export function permissionDetail(name: string, input: any): { detail?: string; diff?: string } {
  const i = input || {};
  switch (name) {
    case 'Bash': return { detail: [i.description, i.command].filter(Boolean).join('\n\n') };
    case 'Write': return { detail: i.file_path, diff: clip(String(i.content ?? '').split('\n').map((l) => '+' + l).join('\n'), 6000) };
    case 'Edit': return { detail: i.file_path, diff: miniDiff(i.old_string, i.new_string) };
    case 'MultiEdit': return { detail: i.file_path, diff: (i.edits || []).map((e: any) => miniDiff(e.old_string, e.new_string)).join('\n…\n') };
    case 'Read': return { detail: i.file_path };
    case 'WebFetch': return { detail: [i.url, i.prompt].filter(Boolean).join('\n\n') };
    case 'ExitPlanMode': return { detail: String(i.plan ?? '') };
    default: return { detail: clip(JSON.stringify(i, null, 2), 3000) };
  }
}

function miniDiff(a: unknown, b: unknown): string {
  const minus = String(a ?? '').split('\n').map((l) => '-' + l);
  const plus = String(b ?? '').split('\n').map((l) => '+' + l);
  return clip([...minus, ...plus].join('\n'), 6000);
}

/** Recorta strings largos de un input de herramienta para no inflar mensajes. */
export function slimInput(input: any, n = 2000): any {
  if (typeof input === 'string') return clip(input, n);
  if (Array.isArray(input)) return input.slice(0, 50).map((x) => slimInput(x, n));
  if (input && typeof input === 'object') {
    const o: any = {};
    for (const [k, v] of Object.entries(input)) o[k] = slimInput(v, n);
    return o;
  }
  return input;
}

export function toolResultText(content: unknown, n = 2000): string {
  let s: string;
  if (typeof content === 'string') s = content;
  else if (Array.isArray(content)) s = content.map((c: any) => (c?.type === 'text' ? c.text : c?.type === 'image' ? '[imagen]' : '')).join('\n');
  else s = content == null ? '' : JSON.stringify(content);
  return clip(s, n);
}
