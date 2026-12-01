// Conversaciones nativas de Claude que se están usando FUERA de la app ahora mismo:
// - un `claude` vivo en el servidor con ese session id (~/.claude*/sessions/<pid>.json con pid vivo,
//   o un proceso con `--resume <id>` / `--session-id <id>` en su línea de órdenes);
// - (lo de «.jsonl modificado hace poco», p. ej. por conv-sync desde un PC, lo resuelve chats.ts con history.mtimeOf).
// Se refresca con un sondeo suave (lo llama chats.ts cada ~15 s); nada de leer los .jsonl.
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { claudeAccounts } from './adapters/claude.ts';

const pexec = promisify(execFile);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Ventana de «se está usando en otro dispositivo» por mtime del .jsonl (min). */
export const ELSEWHERE_MS = Number(process.env.JC_ELSEWHERE_MIN || 3) * 60_000;

function alive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 1) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM'; }
}

class Presence {
  /** sessionId -> pista legible */
  procs = new Map<string, string>();

  /** `ownSessions`: sesiones cuyo proceso es de la app (no cuentan como «otro sitio»). */
  async refresh(ownSessions: Set<string>): Promise<void> {
    const found = new Map<string, string>();
    // 1) ficheros de sesión del CLI interactivo (todas las cuentas)
    for (const acc of claudeAccounts()) {
      const dir = path.join(acc.dir, 'sessions');
      let files: string[] = [];
      try { files = fs.readdirSync(dir).filter((f) => f.endsWith('.json')); } catch { continue; }
      for (const f of files) {
        const pid = Number(f.slice(0, -5));
        if (!alive(pid)) continue;
        try {
          const j = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
          if (typeof j.sessionId === 'string' && UUID.test(j.sessionId)) found.set(j.sessionId, 'Claude abierto en el servidor');
        } catch { /* fichero a medio escribir */ }
      }
    }
    // 2) procesos con --resume/--session-id (Happier, terminales, etc.)
    try {
      const { stdout } = await pexec('ps', ['-eo', 'args='], { timeout: 5000, maxBuffer: 8 * 1024 * 1024 });
      for (const line of stdout.split('\n')) {
        if (!line.includes('--resume') && !line.includes('--session-id')) continue;
        const m = /--(?:resume|session-id)[ =]([0-9a-f-]{36})/.exec(line);
        if (m && UUID.test(m[1]) && !found.has(m[1])) found.set(m[1], 'Proceso de Claude en el servidor');
      }
    } catch { /* sin ps: nos quedamos con lo anterior */ }
    for (const sid of ownSessions) found.delete(sid);
    this.procs = found;
  }
}

export const presence = new Presence();
