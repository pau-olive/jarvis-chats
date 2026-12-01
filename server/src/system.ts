// Estado del servidor de casa para no saturarlo: RAM, swap, carga, procesos de los chats e IAs locales.
import fs from 'node:fs';
import os from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { LocalAi, SystemInfo, SystemProc } from '../../shared/types.ts';
import { config } from './config.ts';
import { chats } from './chats.ts';
import { targetLabelSync } from './adapters/index.ts';

const pexec = promisify(execFile);
const PAGE = 4096;
const BUSY = ['running', 'waiting_permission', 'waiting_answer', 'waking_model'];

function meminfo(): Record<string, number> {
  const out: Record<string, number> = {};
  try {
    for (const l of fs.readFileSync('/proc/meminfo', 'utf8').split('\n')) {
      const m = l.match(/^(\w+):\s+(\d+)/);
      if (m) out[m[1]] = Number(m[2]) * 1024;
    }
  } catch {}
  return out;
}

/** Tabla pid -> {ppid, rss} de todos los procesos (lectura barata de /proc). */
function procTable(): Map<number, { ppid: number; rss: number }> {
  const t = new Map<number, { ppid: number; rss: number }>();
  let dirs: string[] = [];
  try { dirs = fs.readdirSync('/proc'); } catch { return t; }
  for (const d of dirs) {
    if (!/^\d+$/.test(d)) continue;
    try {
      const stat = fs.readFileSync(`/proc/${d}/stat`, 'utf8');
      // el nombre va entre paréntesis y puede tener espacios: cortar tras el último ')'
      const f = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
      const ppid = Number(f[1]);
      const rss = Number(f[21]) * PAGE; // campo 24 (rss en páginas)
      t.set(Number(d), { ppid, rss });
    } catch {}
  }
  return t;
}

async function tmuxPanes(): Promise<{ id: string; pid: number }[]> {
  try {
    const { stdout } = await pexec('tmux', ['-L', config.tmuxSocket, 'list-panes', '-a', '-F', '#{session_name} #{pane_pid}'], { timeout: 5000 });
    const out: { id: string; pid: number }[] = [];
    for (const l of stdout.split('\n')) {
      const m = l.match(/^jc-(\S+) (\d+)$/);
      if (m) out.push({ id: m[1], pid: Number(m[2]) });
    }
    return out;
  } catch { return []; } // sin servidor tmux = ningún chat vivo
}

function chatProcs(panes: { id: string; pid: number }[]): SystemProc[] {
  if (!panes.length) return [];
  const t = procTable();
  const kids = new Map<number, number[]>();
  for (const [pid, p] of t) { const l = kids.get(p.ppid); if (l) l.push(pid); else kids.set(p.ppid, [pid]); }
  const res = new Map<string, SystemProc>();
  for (const pn of panes) {
    let rss = 0, n = 0;
    const pila = [pn.pid];
    const vistos = new Set<number>();
    while (pila.length) {
      const pid = pila.pop()!;
      if (vistos.has(pid)) continue;
      vistos.add(pid);
      const p = t.get(pid);
      if (!p) continue;
      rss += p.rss; n++;
      for (const k of kids.get(pid) ?? []) pila.push(k);
    }
    const c = chats.get(pn.id);
    const prev = res.get(pn.id);
    if (prev) { prev.rss += rss; prev.procs += n; continue; }
    res.set(pn.id, {
      chatId: pn.id, title: c?.title || 'Chat sin registro', agent: c?.agent ?? '', agentLabel: c ? targetLabelSync(c.agent) : '',
      status: c?.status ?? 'idle', busy: !!c && BUSY.includes(c.status), rss, procs: n,
      lastActivity: c ? (c.lastActivity ?? c.updatedAt) : undefined,
    });
  }
  return [...res.values()].sort((a, b) => b.rss - a.rss);
}

const AIS: { id: LocalAi['id']; label: string; health: string }[] = [
  // puerto DESTINO de ia-timbre (no el de escucha): consultarlo no despierta el modelo
  { id: 'pc', label: 'IA del PC', health: 'http://127.0.0.1:18090/health' },
  { id: 'asus', label: 'IA del ASUS', health: 'http://127.0.0.1:11435/health' },
  { id: 'ink', label: 'Inkling del PC', health: 'http://127.0.0.1:18094/health' },
  { id: 'mac', label: 'Inkling del Mac Studio', health: 'http://127.0.0.1:18098/health' },
  { id: 'macqwen', label: 'Qwen3.8 del Mac Studio', health: 'http://127.0.0.1:18100/health' },
];
let aiCache: { at: number; v: LocalAi[] } | null = null;

async function localAis(): Promise<LocalAi[]> {
  if (aiCache && Date.now() - aiCache.at < 20_000) return aiCache.v;
  const v = await Promise.all(AIS.map(async (a): Promise<LocalAi> => {
    let service: LocalAi['service'] = 'unknown';
    try {
      const { stdout } = await pexec('systemctl', ['is-active', `ia-timbre@${a.id}`], { timeout: 3000 });
      service = stdout.trim() === 'active' ? 'active' : 'unknown';
    } catch (e: any) {
      const s = String(e?.stdout || '').trim();
      service = s === 'failed' ? 'failed' : s === 'inactive' ? 'inactive' : 'unknown';
    }
    let loaded = false;
    try { const r = await fetch(a.health, { signal: AbortSignal.timeout(2500) }); loaded = r.ok; } catch {}
    return { id: a.id, label: a.label, service, loaded };
  }));
  aiCache = { at: Date.now(), v };
  return v;
}

let cache: { at: number; p: Promise<SystemInfo> } | null = null;

export function systemInfo(): Promise<SystemInfo> {
  // varios clientes sondeando a la vez comparten la misma lectura (3 s)
  if (cache && Date.now() - cache.at < 3000) return cache.p;
  const p = (async (): Promise<SystemInfo> => {
    const m = meminfo();
    const total = m.MemTotal ?? os.totalmem();
    const available = m.MemAvailable ?? os.freemem();
    const [panes, ai] = await Promise.all([tmuxPanes(), localAis()]);
    const procs = chatProcs(panes);
    const l = os.loadavg();
    return {
      at: Date.now(),
      mem: { total, available, used: total - available },
      swap: { total: m.SwapTotal ?? 0, used: (m.SwapTotal ?? 0) - (m.SwapFree ?? 0) },
      load: [l[0], l[1], l[2]],
      cpus: os.cpus().length,
      chats: procs,
      chatsRss: procs.reduce((s, x) => s + x.rss, 0),
      ai,
    };
  })();
  cache = { at: Date.now(), p };
  p.catch(() => { cache = null; });
  return p;
}

export function invalidateSystem() { cache = null; }
