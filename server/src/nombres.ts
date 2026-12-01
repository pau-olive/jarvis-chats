// Nombre de los chats nuevos generado por IA, como el ai-title de Claude Code en las terminales.
// Tras el primer mensaje el chat lleva un título provisional (el mensaje recortado, SIN la etiqueta «[Le hablo desde: …]»)
// y en segundo plano se le pide a Claude (haiku, CLI en modo -p) un título corto. Si falla o tarda, se queda el provisional.
import { envSalida } from './salida.ts';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { spawn } from 'node:child_process';
import { accountByName } from './adapters/claude.ts';
import { sinEtiquetaEquipo } from './equipo.ts';
import { clip, oneLine } from './util.ts';

const CLAUDE_BIN = process.env.JC_CLAUDE_BIN || path.join(os.homedir(), '.local/bin/claude');
const MODELO = process.env.JC_TITULO_MODELO || 'haiku';
const TIMEOUT_MS = 60_000;
const MAX_A_LA_VEZ = 2;

const SISTEMA = 'Pones nombre a conversaciones, como el título automático de Claude Code. ' +
  'Devuelve un título corto de 3 a 6 palabras en español que describa el tema o la tarea; ' +
  'sin comillas, sin punto final, sin emojis, sin prefijos como «Título:». Solo el título, en una línea.';

let enCurso = 0;
const cola: (() => void)[] = [];
async function turno<T>(fn: () => Promise<T>): Promise<T> {
  if (enCurso >= MAX_A_LA_VEZ) await new Promise<void>((r) => cola.push(r));
  enCurso++;
  try { return await fn(); } finally { enCurso--; cola.shift()?.(); }
}

function pedir(texto: string, cuenta: string | undefined): Promise<string> {
  const acc = accountByName(cuenta);
  const env: NodeJS.ProcessEnv = { ...process.env, DISABLE_AUTOUPDATER: '1', JC_APP: '1' };
  delete env.JC_CHAT_ID;
  if (!acc.isDefault) env.CLAUDE_CONFIG_DIR = acc.dir; else delete env.CLAUDE_CONFIG_DIR;
  try { const t = fs.readFileSync(path.join(acc.dir, 'token'), 'utf8').trim(); if (t) env.CLAUDE_CODE_OAUTH_TOKEN = t; } catch {}
  Object.assign(env, envSalida());
  const args = ['-p', '--model', MODELO, '--no-session-persistence', '--tools', '', '--setting-sources', '', '--strict-mcp-config',
    '--system-prompt', SISTEMA, '--output-format', 'text'];
  const prompt = `Primer mensaje de Pau en un chat nuevo:\n"""\n${clip(texto, 3000)}\n"""\nResponde SOLO con el título.`;
  return new Promise((resolve, reject) => {
    const p = spawn(CLAUDE_BIN, args, { env, cwd: os.tmpdir(), stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '', err = '';
    const timer = setTimeout(() => { p.kill('SIGKILL'); reject(new Error('tiempo agotado')); }, TIMEOUT_MS);
    p.stdout.on('data', (d) => { out += d; });
    p.stderr.on('data', (d) => { err += d; });
    p.on('error', (e) => { clearTimeout(timer); reject(e); });
    p.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0 && out.trim()) resolve(out); else reject(new Error(`salió con ${code}: ${clip(oneLine(err || out), 200)}`));
    });
    p.stdin.end(prompt);
  });
}

/** Deja la respuesta del modelo en un título limpio (o '' si no sirve). */
export function limpiarNombre(r: string): string {
  let t = r.split('\n').map((l) => l.trim()).find(Boolean) ?? '';
  const comillas = (x: string) => x.replace(/^[*_#\s]+|[*_\s]+$/g, '').replace(/^["'«“‘`]+|["'»”’`]+$/g, '').trim();
  t = comillas(comillas(t).replace(/^(t[ií]tulo|title)\s*:\s*/i, '')).replace(/[.。]+$/, '').trim();
  t = sinEtiquetaEquipo(t).trim();
  if (!t || t.length > 80 || /^(lo siento|no puedo|i can'?t|sorry)/i.test(t)) return '';
  return t;
}

/** Pide a Claude un nombre para el chat. Devuelve '' si no hay forma (nunca lanza). */
export async function generarNombre(texto: string, cuenta?: string): Promise<string> {
  const limpio = sinEtiquetaEquipo(texto).trim();
  if (!limpio) return '';
  return turno(async () => {
    const porDefecto = accountByName(undefined).name;
    const cuentas = [...new Set([cuenta ? accountByName(cuenta).name : porDefecto, porDefecto])];
    for (const c of cuentas) {
      try {
        const n = limpiarNombre(await pedir(limpio, c));
        if (n) return n;
      } catch (e) {
        console.warn(`[nombres] no se pudo generar el nombre (cuenta ${c}):`, (e as Error).message);
      }
    }
    return '';
  });
}
