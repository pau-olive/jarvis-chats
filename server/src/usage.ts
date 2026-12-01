// Uso de una cuenta de Claude (lo que enseña /usage en Claude Code): ventana de 5 h y ventana semanal, las DOS.
//
// De dónde sale cada dato (comprobado con las tres cuentas el 13/11/2026):
//  - Cuenta con .credentials.json (login normal): GET /api/oauth/usage → five_hour y seven_day siempre, con % y hora.
//  - Cuenta con `claude setup-token` (cuentas extra): su token solo tiene scope user:inference, así que /api/oauth/usage
//    responde 429 y /api/oauth/profile 403. Única vía: una pregunta mínima (1 token de haiku) y leer las cabeceras
//    `anthropic-ratelimit-unified-*`. OJO: esas cabeceras solo traen la ventana de 5 h cuando ya está alta (cuando es
//    la «representative-claim» o ha pasado un umbral); mientras va holgada solo viene la semanal. Que no venga NO
//    significa que la cuenta no tenga límite de 5 h (lo tiene: el 13/11 se paró con «You've hit your 5-hour limit
//    · resets 2:10pm»): significa que la cuenta va holgada de 5 h y la API no da el número.
//  - Y si un chat se paró por el límite, limites.ts lo tiene apuntado: esa ventana sale al 100 % hasta su hora.
import { envSalida } from './salida.ts';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { accountByName, claudeAccounts } from './adapters/claude.ts';
import { limitesDe, olvidarLimite, type Ventana } from './limites.ts';

export interface UsageWindow {
  key: string;
  label: string;
  utilization: number;
  resetsAt: number;
  /** la API no da el número de esta ventana ahora mismo (va holgada): enseñar «sin dato», no 0 % */
  sinDato?: boolean;
  /** el 100 % no lo dice la API, lo delata el error de parada de un chat */
  deError?: boolean;
}
export interface UsageInfo {
  account: string;
  windows: UsageWindow[];
  status?: string;
  error?: string;
  /** de dónde salieron los datos (para diagnóstico) */
  fuente?: 'oauth' | 'cabeceras' | 'proceso';
  at: number;
}

const LABEL: Record<string, string> = { five_hour: '5 h', seven_day: 'Semana', seven_day_opus: 'Semana · Opus', seven_day_sonnet: 'Semana · Sonnet' };
const ORDEN = ['five_hour', 'seven_day', 'seven_day_opus', 'seven_day_sonnet'];
const CLAUDE_BIN = process.env.JC_CLAUDE_BIN || path.join(os.homedir(), '.local/bin/claude');
const MODELO_SONDA = process.env.JC_USAGE_MODEL || 'claude-haiku-4-5';
const cache = new Map<string, UsageInfo>();
const enVuelo = new Map<string, Promise<UsageInfo>>();
const TTL = 120_000;

async function viaOauth(dir: string): Promise<UsageWindow[] | null> {
  let tok: string | undefined;
  try { tok = JSON.parse(fs.readFileSync(path.join(dir, '.credentials.json'), 'utf8')).claudeAiOauth?.accessToken; } catch {}
  if (!tok) return null;
  try {
    const r = await fetch('https://api.anthropic.com/api/oauth/usage', {
      headers: { Authorization: `Bearer ${tok}`, 'anthropic-beta': 'oauth-2025-04-20' }, signal: AbortSignal.timeout(15_000),
    });
    if (!r.ok) return null;
    const j = await r.json() as Record<string, { utilization?: number; resets_at?: string } | null>;
    const out: UsageWindow[] = [];
    for (const k of ORDEN) {
      const w = j[k];
      if (w && typeof w.utilization === 'number') out.push({ key: k, label: LABEL[k], utilization: w.utilization / 100, resetsAt: w.resets_at ? Date.parse(w.resets_at) : 0 });
    }
    return out.length ? out : null;
  } catch { return null; }
}

/**
 * Cuentas con setup-token: una petición mínima (1 token de haiku) y se leen las cabeceras
 * anthropic-ratelimit-unified-*, que es lo mismo que ve Claude Code. Se leen aunque la respuesta sea 429
 * (justo cuando la cuenta está sin cupo es cuando la API manda la ventana de 5 h con su hora de reinicio).
 */
async function viaCabeceras(dir: string): Promise<{ windows: UsageWindow[]; status?: string } | null> {
  let tok = '';
  try { tok = fs.readFileSync(path.join(dir, 'token'), 'utf8').trim(); } catch {}
  if (!tok) return null;
  try {
    const r = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST', signal: AbortSignal.timeout(20_000),
      headers: { Authorization: `Bearer ${tok}`, 'anthropic-beta': 'oauth-2025-04-20', 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
      body: JSON.stringify({ model: MODELO_SONDA, max_tokens: 1, system: "You are Claude Code, Anthropic's official CLI for Claude.", messages: [{ role: 'user', content: '.' }] }),
    });
    await r.arrayBuffer().catch(() => {});
    const h = (k: string) => r.headers.get(`anthropic-ratelimit-unified-${k}`);
    const ventanas: [string, string][] = [['5h', 'five_hour'], ['7d', 'seven_day'], ['7d_opus', 'seven_day_opus'], ['7d_sonnet', 'seven_day_sonnet']];
    const windows: UsageWindow[] = [];
    for (const [c, k] of ventanas) {
      const u = h(`${c}-utilization`);
      if (u != null && u !== '' && !Number.isNaN(Number(u))) windows.push({ key: k, label: LABEL[k], utilization: Number(u), resetsAt: Number(h(`${c}-reset`) || 0) * 1000 });
    }
    if (!windows.length) return null;
    return { windows, status: h('status') ?? undefined };
  } catch { return null; }
}

function viaProbe(name: string): Promise<{ windows: UsageWindow[]; status?: string }> {
  const acc = accountByName(name);
  const env: NodeJS.ProcessEnv = { ...process.env, DISABLE_AUTOUPDATER: '1' };
  if (!acc.isDefault) env.CLAUDE_CONFIG_DIR = acc.dir;
  try { const t = fs.readFileSync(path.join(acc.dir, 'token'), 'utf8').trim(); if (t) env.CLAUDE_CODE_OAUTH_TOKEN = t; } catch {}
  Object.assign(env, envSalida());
  return new Promise((resolve, reject) => {
    const p = spawn(CLAUDE_BIN, ['-p', '.', '--model', 'haiku', '--output-format', 'stream-json', '--verbose', '--no-session-persistence'], { env, cwd: os.tmpdir() });
    let buf = ''; const windows = new Map<string, UsageWindow>(); let status: string | undefined;
    const timer = setTimeout(() => { p.kill('SIGKILL'); reject(new Error('Tiempo agotado')); }, 45_000);
    p.stdout.on('data', (d) => {
      buf += d;
      let i: number;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i); buf = buf.slice(i + 1);
        if (!line.includes('rate_limit_event')) continue;
        try {
          const info = JSON.parse(line).rate_limit_info;
          status = info.status;
          for (const [k, w] of Object.entries<{ utilization?: number; resetsAt?: number }>(info.unifiedWindows ?? {})) {
            if (typeof w.utilization === 'number') windows.set(k, { key: k, label: LABEL[k] ?? k, utilization: w.utilization, resetsAt: (w.resetsAt ?? 0) * 1000 });
          }
        } catch {}
      }
    });
    p.on('error', (e) => { clearTimeout(timer); reject(e); });
    p.on('close', () => { clearTimeout(timer); resolve({ windows: [...windows.values()], status }); });
  });
}

/**
 * Deja siempre las dos ventanas que le importan a Pau (5 h y Semana), en ese orden:
 *  - si la API no dio una, va con `sinDato` (la cuenta va holgada ahí, pero el número no se sabe);
 *  - si un chat se paró por el límite de esa ventana y aún no ha vuelto, va al 100 % con su hora (`deError`).
 */
function completar(account: string, windows: UsageWindow[], now = Date.now()): UsageWindow[] {
  const porClave = new Map(windows.map((w) => [w.key, w]));
  const vistos = limitesDe(account, now);
  for (const k of ['five_hour', 'seven_day'] as Ventana[]) {
    const dato = porClave.get(k);
    if (dato) {
      // la API manda sobre lo apuntado por un error viejo, salvo que ella misma diga que está al 100 %
      if (vistos[k] && dato.utilization < 1) olvidarLimite(account, k);
      continue;
    }
    if (vistos[k]) porClave.set(k, { key: k, label: LABEL[k], utilization: 1, resetsAt: vistos[k]!, deError: true });
    else porClave.set(k, { key: k, label: LABEL[k], utilization: 0, resetsAt: 0, sinDato: true });
  }
  const orden = (k: string) => { const i = ORDEN.indexOf(k); return i < 0 ? ORDEN.length : i; };
  return [...porClave.values()].sort((a, b) => orden(a.key) - orden(b.key));
}

async function consultar(name: string): Promise<UsageInfo> {
  const acc = accountByName(name);
  try {
    let fuente: UsageInfo['fuente'] | undefined;
    let windows = acc.isDefault ? await viaOauth(acc.dir) : null;
    let status: string | undefined;
    if (windows) fuente = 'oauth';
    if (!windows) { const r = await viaCabeceras(acc.dir); if (r) { windows = r.windows; status = r.status; fuente = 'cabeceras'; } }
    if (!windows) { const r = await viaProbe(acc.name); windows = r.windows; status = r.status; fuente = 'proceso'; }
    return { account: acc.name, windows: completar(acc.name, windows), status, fuente, at: Date.now() };
  } catch (e) {
    // sin datos de la API, al menos se enseña lo que delató el error de parada
    return { account: acc.name, windows: completar(acc.name, []), error: (e as Error).message, at: Date.now() };
  }
}

export async function usageOf(name: string, force = false): Promise<UsageInfo> {
  const acc = accountByName(name);
  const hit = cache.get(acc.name);
  if (!force && hit && Date.now() - hit.at < TTL) return { ...hit, windows: completar(acc.name, hit.windows.filter((w) => !w.sinDato && !w.deError)) };
  const yendo = enVuelo.get(acc.name);
  if (yendo) return yendo;                            // varias pestañas a la vez: una sola petición a la API
  const p = consultar(acc.name).then((info) => { cache.set(acc.name, info); return info; }).finally(() => enVuelo.delete(acc.name));
  enVuelo.set(acc.name, p);
  return p;
}

/** Según lo último consultado a la API, alguna ventana de esa cuenta está al 100 % y aún no se ha renovado. */
export function agotadaEnCache(name: string, now = Date.now()): boolean {
  const hit = cache.get(name);
  return !!hit?.windows.some((w) => !w.sinDato && w.utilization >= 1 && (!w.resetsAt || w.resetsAt > now) && now - hit.at < 6 * 3600_000);
}

/** Uso de TODAS las cuentas de Claude (para los indicadores del selector y de Ajustes). */
export async function usageAll(force = false): Promise<UsageInfo[]> {
  return Promise.all(claudeAccounts().map((a) => usageOf(a.name, force)));
}
