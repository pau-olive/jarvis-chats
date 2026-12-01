// Comandos de barra («/compact», «/usage», skills…) para el desplegable del compositor, como en Claude Code.
//
// De dónde salen (30/11/2026):
//  - Claude Code: la respuesta a `initialize` (control_request del stream-json) trae `commands` con nombre, descripción,
//    argumentos y alias: los suyos, las skills y los comandos de usuario. Cada chat de Claude ya lo pide al arrancar
//    (adapters/claude.ts → guardarComandosClaude); si aún no hay ninguno vivo con esa cuenta, se lanza una sonda.
//  - Jarvis: los que hace la propia app en todas las plataformas (/btw, /usage, /model, /clear, /rename), con su
//    descripción en castellano. Sustituyen a los de Claude Code con el mismo nombre (en el modo -p no harían nada útil).
//  - Los que en la app no tienen sentido (colores de la terminal, volcados de memoria, internos) no salen.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { accountByName } from './adapters/claude.ts';
import { envSalida } from './salida.ts';

export interface Comando {
  name: string;
  description: string;
  /** pista de argumentos («<modelo>», «[nombre]»…) */
  args?: string;
  aliases?: string[];
  /** jarvis: lo hace la app · claude: comando de Claude Code · skill: skill o comando de usuario */
  tipo: 'jarvis' | 'claude' | 'skill';
  /** se ejecuta al momento con Enter (sin argumentos obligatorios) */
  directo?: boolean;
}

interface CmdClaude { name: string; description?: string; argumentHint?: string; aliases?: string[]; builtin?: boolean }

const CLAUDE_BIN = process.env.JC_CLAUDE_BIN || path.join(os.homedir(), '.local/bin/claude');
const TTL = 6 * 3600_000;
const cache = new Map<string, { at: number; cmds: CmdClaude[] }>();
const enVuelo = new Map<string, Promise<CmdClaude[]>>();

/** lo llama el adaptador de Claude con la respuesta a su `initialize` (gratis: ya la pide al arrancar) */
export function guardarComandosClaude(account: string, cmds: unknown) {
  if (Array.isArray(cmds) && cmds.length) cache.set(account, { at: Date.now(), cmds: cmds as CmdClaude[] });
}

// Comandos de la app: funcionan igual en el móvil, en Windows y en el navegador
const JARVIS: Record<string, Comando> = {
  btw: { name: 'btw', tipo: 'jarvis', args: '<pregunta>', description: 'Pregunta rápida aparte: no interrumpe lo que esté haciendo ni queda en la conversación' },
  usage: { name: 'usage', tipo: 'jarvis', aliases: ['cost', 'stats'], directo: true, description: 'Cuánto lleva gastado la cuenta de Claude (ventana de 5 h y semana)' },
  model: { name: 'model', tipo: 'jarvis', directo: true, description: 'Cambiar de modelo o de cuenta (abre el selector)' },
  clear: { name: 'clear', tipo: 'jarvis', aliases: ['new', 'reset'], directo: true, description: 'Empezar un chat nuevo con la misma IA, sin contexto (este se queda en la lista)' },
  rename: { name: 'rename', tipo: 'jarvis', aliases: ['name'], args: '<nombre>', description: 'Cambiar el nombre de este chat' },
};
const JARVIS_CLAUDE = ['btw', 'usage', 'model', 'clear', 'rename'];
const JARVIS_OTROS = ['btw', 'model', 'clear', 'rename'];

// De Claude Code que en la app no pintan nada (son de la terminal, internos o ya retirados)
const OCULTOS = new Set(['color', 'focus', 'heapdump', '__remote-workflow', 'workflow-launch-exec', 'agents', 'design', 'design-consent',
  'design-revoke', 'import', 'auto-mode-setup', 'team-onboarding', 'reload-plugins', 'list-agents']);

// Descripción en castellano de los de Claude Code (si no está aquí, sale la suya)
const ES: Record<string, string> = {
  compact: 'Resumir la conversación para liberar contexto (después cada mensaje gasta mucho menos). Puedes decirle qué conservar',
  context: 'Ver cuánto contexto lleva ocupado el chat',
  autocompact: 'A partir de cuántos tokens compacta solo',
  effort: 'Nivel de esfuerzo (razonamiento) del modelo',
  fast: 'Modo rápido de Opus (on/off)',
  advisor: 'Que consulte a un modelo más potente en los momentos clave',
  config: 'Cambiar un ajuste de Claude Code (clave=valor)',
  'output-style': 'Ver o cambiar el estilo de las respuestas',
  init: 'Crear un CLAUDE.md con la documentación del proyecto',
  mcp: 'Gestionar los servidores MCP (reconectar, activar, desactivar)',
  'reload-skills': 'Recargar las skills cambiadas en disco durante el chat',
  'code-review': 'Revisar el diff actual (o un PR/rama) buscando fallos; --fix para arreglarlos',
  simplify: 'Revisar el código cambiado para simplificarlo y aplicar las mejoras',
  'security-review': 'Revisión de seguridad de los cambios pendientes de la rama',
  'ultrareview': 'Revisión en la nube con varios agentes (de pago: 5–25 $)',
  batch: 'Planificar un cambio grande y repartirlo entre 5–30 agentes en paralelo (cada uno abre un PR)',
  loop: 'Repetir una orden cada cierto tiempo (p. ej. /loop 5m mira el despliegue)',
  schedule: 'Tareas programadas en la nube (cron o a una hora concreta)',
  goal: 'Fijar un objetivo: sigue trabajando hasta cumplirlo',
  recap: 'Resumen de una línea de lo hecho en este chat',
  insights: 'Informe que analiza tus sesiones de Claude Code',
  debug: 'Activar el registro de depuración y ayudar a diagnosticar un problema',
  doctor: 'Revisión de la instalación de Claude Code y limpieza de la configuración',
  'skill-doctor': 'Qué skills cargadas no se usan y ocupan contexto',
  'fewer-permission-prompts': 'Permitir de serie los comandos de solo lectura que más se piden',
  'deep-research': 'Investigación a fondo en la web con fuentes verificadas e informe citado',
  verify: 'Comprobar de punta a punta que un cambio hace lo que debe',
  run: 'Arrancar la app del proyecto y probarla de verdad',
  'run-skill-generator': 'Crear o mejorar la skill que explica cómo arrancar el proyecto',
  'plugin-authoring': 'Crear o cambiar un mod de Claude Code (panel, comando, hook…)',
  'claude-api': 'Referencia de la API de Claude / SDK de Anthropic',
  'workflow-authoring': 'Referencia para escribir scripts de workflow (varios agentes)',
  'claude-approvals': 'Políticas de Claude Approvals (.claude/approvals.yml)',
  'update-config': 'Configurar Claude Code (settings.json, permisos, hooks, variables)',
  dataviz: 'Guía para hacer gráficos y dashboards bien hechos',
  'design-sync': 'Sincronizar un design system de React con Claude Design',
  rewind: 'Volver a un punto anterior de la conversación',
};
const PRIMERO = ['compact', 'context', 'effort', 'fast', 'advisor', 'autocompact', 'init', 'code-review', 'simplify', 'security-review', 'loop', 'goal', 'recap', 'deep-research', 'verify', 'run'];
// Pista de argumentos en castellano
const ES_ARGS: Record<string, string> = {
  compact: '[qué conservar al resumir]', debug: '[qué falla]', batch: '<instrucción>', loop: '[cada cuánto] [orden]',
  simplify: '[qué revisar]', 'claude-approvals': '[qué cambiar o explicar]', config: 'clave=valor', 'design-sync': '[proyecto]',
  doctor: '[prompt-audit [ruta]]', autocompact: '[auto|tokens]', 'output-style': '[estilo]',
};
// Los de Claude Code que se ejecutan solos con Enter (no esperan texto)
const DIRECTOS = new Set(['compact', 'context', 'init', 'recap', 'insights', 'skill-doctor', 'reload-skills', 'security-review', 'simplify', 'fewer-permission-prompts', 'doctor']);

const recortar = (s: string, n = 280) => { const t = s.replace(/\s+/g, ' ').replace(/\s*\((user|project|dynamic workflow)\)\s*$/i, '').trim(); return t.length > n ? t.slice(0, n - 1).trimEnd() + '…' : t; };

/** Sonda: lanza Claude Code con esa cuenta solo para pedirle `initialize` (no gasta cupo: no hay pregunta al modelo) */
function sondaClaude(account: string): Promise<CmdClaude[]> {
  const acc = accountByName(account);
  const env: NodeJS.ProcessEnv = { ...process.env, DISABLE_AUTOUPDATER: '1' };
  if (!acc.isDefault) env.CLAUDE_CONFIG_DIR = acc.dir;
  try { const t = fs.readFileSync(path.join(acc.dir, 'token'), 'utf8').trim(); if (t) env.CLAUDE_CODE_OAUTH_TOKEN = t; } catch {}
  Object.assign(env, envSalida());
  return new Promise((resolve) => {
    const p = spawn(CLAUDE_BIN, ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--no-session-persistence'], { env, cwd: os.homedir() });
    let buf = ''; let hecho = false;
    const fin = (c: CmdClaude[]) => { if (hecho) return; hecho = true; clearTimeout(t); try { p.stdin.end(); } catch {} p.kill('SIGTERM'); resolve(c); };
    const t = setTimeout(() => fin([]), 30_000);
    p.stdout.on('data', (d) => {
      buf += d;
      let i: number;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i); buf = buf.slice(i + 1);
        if (!line.includes('"control_response"')) continue;
        try { const j = JSON.parse(line); if (j.response?.request_id === 'jc-cmds') fin(j.response?.response?.commands ?? []); } catch {}
      }
    });
    p.on('error', () => fin([]));
    p.on('close', () => fin([]));
    p.stdin.write(JSON.stringify({ type: 'control_request', request_id: 'jc-cmds', request: { subtype: 'initialize' } }) + '\n');
  });
}

async function crudosClaude(account: string): Promise<CmdClaude[]> {
  const hit = cache.get(account);
  if (hit && Date.now() - hit.at < TTL) return hit.cmds;
  const yendo = enVuelo.get(account);
  if (yendo) return yendo;
  const p = sondaClaude(account).then((c) => { if (c.length) guardarComandosClaude(account, c); return c.length ? c : hit?.cmds ?? []; }).finally(() => enVuelo.delete(account));
  enVuelo.set(account, p);
  return p;
}

/** Lista para el desplegable: primero los de Jarvis, luego los de Claude Code y al final skills y comandos de usuario */
export async function comandosPara(kind: string, account?: string): Promise<Comando[]> {
  if (kind !== 'claude') return JARVIS_OTROS.map((k) => JARVIS[k]);
  const out: Comando[] = JARVIS_CLAUDE.map((k) => JARVIS[k]);
  const usados = new Set(out.flatMap((c) => [c.name, ...(c.aliases ?? [])]));
  const crudos = await crudosClaude(account || accountByName().name);
  const propios: Comando[] = []; const skills: Comando[] = [];
  for (const c of crudos) {
    if (!c?.name || OCULTOS.has(c.name) || usados.has(c.name)) continue;
    usados.add(c.name);
    const cmd: Comando = {
      name: c.name,
      description: ES[c.name] ?? recortar(c.description || ''),
      ...(ES_ARGS[c.name] || c.argumentHint ? { args: ES_ARGS[c.name] || c.argumentHint } : {}),
      ...(c.aliases?.length ? { aliases: c.aliases.filter((a) => !usados.has(a)) } : {}),
      tipo: c.builtin && !/\((user|project)\)\s*$/.test(c.description || '') ? 'claude' : 'skill',
      ...(DIRECTOS.has(c.name) || (!c.argumentHint && c.builtin && ES[c.name] && /^(Ver|Resumen|Recargar|Qué)/.test(ES[c.name])) ? { directo: true } : {}),
    };
    (cmd.tipo === 'claude' ? propios : skills).push(cmd);
  }
  // los más usados arriba (como los enseña Claude Code), el resto en su orden
  const pos = (n: string) => { const i = PRIMERO.indexOf(n); return i < 0 ? PRIMERO.length : i; };
  propios.sort((a, b) => pos(a.name) - pos(b.name));
  return [...out, ...propios, ...skills];
}
