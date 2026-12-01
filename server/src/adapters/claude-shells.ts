// Shells en segundo plano de Claude Code (Bash con run_in_background, comando pasado a segundo plano por tiempo, Monitor).
// Claude Code escribe su salida en /tmp/claude-<uid>/<cwd>/<sesión>/tasks/<taskId>.output; aquí se localiza y se lee la cola.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { BgShell, ShellOutput } from '../../../shared/types.ts';

export const TASK_ID = /^[a-z0-9]{4,24}$/;

/** id de la tarea en el tool_result de Claude Code, si la herramienta ha quedado en segundo plano */
export function bgTaskId(text: string): string | undefined {
  const m = text.match(/running in background with ID: ([a-z0-9]+)/)
    || text.match(/moved to the background \(ID: ([a-z0-9]+)\)/)
    || text.match(/^Monitor started \(task ([a-z0-9]+)/);
  return m?.[1];
}

/** ruta del fichero de salida que anuncia el tool_result (o el aviso de fin) */
export function outputFile(text: string): string | undefined {
  return text.match(/(\/\S+?\/tasks\/[a-z0-9]+\.output)/)?.[1];
}

/** Estado final según el aviso de fin (task_notification) de Claude Code */
export function shellEnd(status: string, summary?: string): Pick<BgShell, 'state' | 'exitCode' | 'summary'> {
  const st = status === 'completed' ? 'completed' : status === 'failed' ? 'failed' : 'stopped';
  const code = summary?.match(/exit code (-?\d+)/)?.[1];
  return { state: st, ...(code != null ? { exitCode: Number(code) } : st === 'completed' && /^Background command/.test(summary ?? '') ? { exitCode: 0 } : {}), ...(summary ? { summary } : {}) };
}

export function nuevaShell(taskId: string, toolName: string, startedAt = Date.now()): BgShell {
  return { taskId, kind: toolName === 'Monitor' ? 'monitor' : 'shell', state: 'running', startedAt };
}

const TMP_RAIZ = path.join(os.tmpdir(), `claude-${process.getuid?.() ?? 0}`);

function rutaValida(f: string, taskId: string): boolean {
  const n = path.normalize(f);
  return n.startsWith('/tmp/claude-') && n.endsWith(`/tasks/${taskId}.output`) && !n.includes('..');
}

/** Busca el fichero de salida de la tarea (primero la pista guardada; si no, en el tmp de Claude Code) */
export function findShellFile(taskId: string, hint?: string): string | null {
  if (!TASK_ID.test(taskId)) return null;
  if (hint && rutaValida(hint, taskId) && fs.existsSync(hint)) return hint;
  try {
    for (const a of fs.readdirSync(TMP_RAIZ)) {
      let ses: string[] = [];
      try { ses = fs.readdirSync(path.join(TMP_RAIZ, a)); } catch { continue; }
      for (const s of ses) {
        const f = path.join(TMP_RAIZ, a, s, 'tasks', `${taskId}.output`);
        if (fs.existsSync(f)) return f;
      }
    }
  } catch { /* sin tmp de Claude */ }
  return null;
}

/** Quita colores/escapes de terminal y resuelve los \r de las barras de progreso (se queda con lo último de cada línea) */
export function limpiarSalida(s: string): string {
  return s
    // eslint-disable-next-line no-control-regex
    .replace(/\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07]*(\x07|\x1b\\)|\x1b[@-Z\\-_]/g, '')
    .split('\n').map((l) => { const r = l.replace(/\r+$/, ''); const i = r.lastIndexOf('\r'); return i >= 0 ? r.slice(i + 1) : r; }).join('\n')
    // eslint-disable-next-line no-control-regex
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, '');
}

/** Últimos `bytes` del fichero de salida (máx. 64 KB), ya limpios */
export function readShellOutput(taskId: string, hint?: string, bytes = 16 * 1024): ShellOutput {
  const f = findShellFile(taskId, hint);
  if (!f) return { taskId, text: '', size: 0, truncated: false, found: false };
  const n = Math.max(1024, Math.min(64 * 1024, bytes | 0));
  let fd: number | undefined;
  try {
    fd = fs.openSync(f, 'r');
    const st = fs.fstatSync(fd);
    const start = Math.max(0, st.size - n);
    const buf = Buffer.alloc(st.size - start);
    fs.readSync(fd, buf, 0, buf.length, start);
    let text = buf.toString('utf8');
    if (start > 0) { const i = text.indexOf('\n'); text = i >= 0 ? text.slice(i + 1) : text; }
    return { taskId, text: limpiarSalida(text), size: st.size, truncated: start > 0, mtime: st.mtimeMs, found: true };
  } catch {
    return { taskId, text: '', size: 0, truncated: false, found: false };
  } finally {
    if (fd != null) try { fs.closeSync(fd); } catch { /* */ }
  }
}
