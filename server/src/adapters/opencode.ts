// Adaptador de OpenCode con los modelos locales de Pau (IA del PC / IA del ASUS) vía `opencode acp`.
//
// - Lanza `opencode acp` con IA_PC_URL / IA_ASUS_URL apuntando a los proxies ia-timbre, que despiertan
//   el PC o el ASUS al primer uso (1-4 min). Mientras tanto el chat queda en 'waking_model'.
// - Modelo: se fija por OPENCODE_CONFIG_CONTENT (modelo por defecto de la sesión, para no caer nunca en
//   los modelos en la nube de opencode) y además con session/set_config_option {configId:'model'}.
// - Retomar: session/load con el sessionId nativo (la reproducción del historial se descarta).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AgentTarget, ChatRecord, ModelOption } from '../../../shared/types.ts';
import { clip, createAcpAdapter } from './acp.ts';
import { SIN_PERMISOS } from '../permisos.ts';
import { instruccionSalida } from '../archivos.ts';
import { instruccionMovil } from '../movil.ts';
import { instruccionEquipo } from '../equipo.ts';
import { chatDir, salidaDir } from '../config.ts';

/** Nota corta para el modelo local (español, equipos de Pau). Va por `instructions` de OpenCode. */
const INSTRUCCIONES = fileURLToPath(new URL('../../opencode-instrucciones.md', import.meta.url));
const HOME = process.env.HOME || os.homedir();
const BIN = process.env.JC_OPENCODE_BIN || path.join(HOME, '.local/bin/opencode');
const IA_PC_URL = process.env.IA_PC_URL || 'http://127.0.0.1:18089/v1';
const IA_ASUS_URL = process.env.IA_ASUS_URL || 'http://127.0.0.1:18435/v1';
/** Qwen3.8-27B (el de `ia38`): Windows del PC + 5060 del ASUS por RPC, timbre ia-timbre@pc38. */
const IA_PC38_URL = process.env.IA_PC38_URL || 'http://127.0.0.1:18091/v1';
/** Inkling 2 Mini solo en el PC (3070 + expertos en la RAM), timbre ia-timbre@ink. 23/11/2026 */
const IA_INK_URL = process.env.IA_INK_URL || 'http://127.0.0.1:18093/v1';
/** Inkling 2 Mini con oMLX en el Mac Studio (por un túnel SSH), timbre ia-timbre@mac: al encender apaga las VMs del Mac. 23/11/2026 */
const IA_MAC_URL = process.env.IA_MAC_URL || 'http://127.0.0.1:18097/v1';
/** Qwen3.8 27B con oMLX en el Mac Studio, timbre ia-timbre@macqwen; excluye al Inkling del Mac. 24/11/2026
 *  27/11/2026: delante va qwen-router (Mac :8097): `qwen3.8-27b-mlx-mtp` = AUTO (oQ4e oficial, mejor calidad; si se niega,
 *  repite con el HauhauCS sin censura) y `qwen3.8-27b-hauhau` = siempre el HauhauCS. Banco en ~/bench-qwen-mac. */
const IA_MACQWEN_URL = process.env.IA_MACQWEN_URL || 'http://127.0.0.1:18099/v1';

/** Modelo por defecto: el Qwen3.8 del Mac en auto (oQ4e; si se niega, HauhauCS). Lo pidió Pau el 27/11/2026 («ponlo
 *  predeterminado»; antes era «IA del PC (coder 35B)», que sigue en la lista). El Mac lo deja siempre cargado (timbre sin apagado). */
export const DEFAULT_MODEL = 'macqwen/qwen3.8-27b-mlx-mtp';

const LABELS: Record<string, string> = {
  'macqwen/qwen3.8-27b-mlx-mtp': 'Qwen3.8 27B · Mac Studio (auto)',
  'macqwen/qwen3.8-27b-hauhau': 'Qwen3.8 27B · Mac Studio (sin censura)',
  'pc/cybertiel-coder-35b': 'IA del PC (coder 35B)',
  'pc38/qwen3.8-27b': 'Qwen3.8 27B · PC+ASUS (el de ia38)',
  'ink/inkling-2-mini': 'Inkling 2 Mini · PC (3070)',
  'mac/inkling-2-mini-mlx': 'Inkling 2 Mini · Mac Studio',
  'pc/qwen3.5-9b-unlocked': 'IA del PC (rápida 9B)',
  'pc/qwen3.6-35b-unlocked': 'IA del PC (35B)',
  'asus/qwen3.6-35b-a3b': 'IA del ASUS',
};
const ORDER = Object.keys(LABELS);

/** Lo mismo que saben los Claude de Jarvis (27/11/2026, Pau: «ha de tener el mismo contexto que todos»): sus instrucciones
 *  globales (~/.claude/CLAUDE.md) y el ÍNDICE de memorias de las cuentas de Claude, con la ruta de cada carpeta para que lea
 *  con `cat` solo la que haga falta. Son ~2k tokens: las skills enteras (~15k) siguen fuera porque llenaban el contexto. */
// carpetas de memoria de Claude (las que tienen MEMORY.md) separadas por comas; opcional
const MEMORIAS = (process.env.JC_MEMORIAS || '').split(',').map((d) => d.trim().replace(/^~(?=\/)/, HOME)).filter(Boolean);
function contextoComun(): string {
  const out: string[] = ['# Lo que saben todos los asistentes de Pau', ''];
  try { out.push(fs.readFileSync(path.join(HOME, '.claude/CLAUDE.md'), 'utf8').trim(), ''); } catch { /* sin CLAUDE.md */ }
  out.push('## Memoria compartida', '',
    'Antes de buscar a ciegas (find/grep por todo el disco), mira aquí: cada línea es un fichero de memoria con lo que ya se sabe',
    '(cómo se hace, dónde está, qué se decidió). Ábrelo con `cat <carpeta>/<fichero>.md` y síguelo. Si no sabes algo, dilo y pregunta.', '');
  for (const dir of MEMORIAS) {
    try {
      const idx = fs.readFileSync(path.join(dir, 'MEMORY.md'), 'utf8').split('\n').filter((l) => l.startsWith('- ['));
      if (idx.length) out.push(`Carpeta \`${dir}\`:`, ...idx, '');
    } catch { /* cuenta sin memoria */ }
  }
  return out.join('\n');
}

/** Ficheros extra de contexto por modelo (p. ej. una chuleta para un modelo con RAG). JC_EXTRAS_MODELO = JSON {sufijo: ruta}. */
function extrasDelModelo(model: string): string[] {
  let m: Record<string, string> = {};
  try { m = JSON.parse(process.env.JC_EXTRAS_MODELO || '{}'); } catch { /* mal formado */ }
  return Object.entries(m).filter(([suf, f]) => model.endsWith(suf) && fs.existsSync(f)).map(([, f]) => f);
}

/** Instrucciones propias de cada chat (carpeta salida/ para mandarle archivos a Pau, móvil y equipos), igual que Claude y Codex.
 *  OpenCode solo acepta rutas en `instructions`, así que se escriben en <chat>/opencode-chat.md al lanzar la sesión. 23/11/2026 */
function instruccionesDelChat(chatId: string): string | null {
  try {
    fs.mkdirSync(salidaDir(chatId), { recursive: true });
    const f = path.join(chatDir(chatId), 'opencode-chat.md');
    fs.writeFileSync(f, ['# Este chat', '', `- ${instruccionSalida(chatId)} Usa la ruta completa de esa carpeta: tú SÍ puedes mandarle archivos así.`, `- ${instruccionMovil()}`, `- ${instruccionEquipo()}`, '', contextoComun()].join('\n'));
    return f;
  } catch (e) {
    console.warn('[opencode] instrucciones del chat', chatId, (e as Error).message);
    return null;
  }
}

function machineOf(model: string): { label: string; url: string } | null {
  if (model.startsWith('pc38/')) return { label: 'el Qwen3.8 del PC (con el ASUS)', url: IA_PC38_URL };
  if (model.startsWith('ink/')) return { label: 'el Inkling del PC', url: IA_INK_URL };
  if (model.startsWith('macqwen/')) return { label: 'el Qwen3.8 del Mac Studio', url: IA_MACQWEN_URL };
  if (model.startsWith('mac/')) return { label: 'el Inkling del Mac Studio', url: IA_MAC_URL };
  if (model.startsWith('pc/')) return { label: 'la IA del PC', url: IA_PC_URL };
  if (model.startsWith('asus/')) return { label: 'la IA del ASUS', url: IA_ASUS_URL };
  return null;
}

function modelFor(chat: ChatRecord): string {
  const m = (chat.model || '').trim();
  return m && m !== 'default' ? m : DEFAULT_MODEL;
}

/** Lee los modelos de ~/.config/opencode/opencode.json (proveedores pc, pc38, ink, mac, macqwen y asus). */
function readModels(): ModelOption[] {
  const found: string[] = [];
  try {
    const cfg = JSON.parse(fs.readFileSync(path.join(HOME, '.config/opencode/opencode.json'), 'utf8'));
    for (const prov of ['pc', 'pc38', 'ink', 'mac', 'macqwen', 'asus']) for (const m of Object.keys(cfg?.provider?.[prov]?.models ?? {})) found.push(`${prov}/${m}`);
  } catch { /* sin config: usar la lista conocida */ }
  const ids = found.length ? found : ORDER;
  ids.sort((a, b) => (ORDER.indexOf(a) + 1 || 99) - (ORDER.indexOf(b) + 1 || 99));
  if (!ids.includes(DEFAULT_MODEL)) ids.unshift(DEFAULT_MODEL);
  return ids.map((id) => ({
    id,
    label: LABELS[id] ?? (id.startsWith('pc/') ? `IA del PC (${id.slice(3)})` : id.startsWith('asus/') ? `IA del ASUS (${id.slice(5)})` : id),
    ...(id === DEFAULT_MODEL ? { default: true } : {}),
  }));
}

async function quickOk(url: string, ms: number): Promise<boolean> {
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(ms) });
    return r.ok;
  } catch {
    return false;
  }
}

/** ia-timbre contesta al momento «IA-APAGADA» si la máquina no está en la red (PC apagado o suspendido). */
const vistoApagada = new Map<string, number>(); // chat.id -> cuándo vimos la máquina apagada
async function apagada(url: string): Promise<boolean> {
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(8000) });
    return r.status === 503 && (await r.text()).includes('IA-APAGADA');
  } catch {
    return false;
  }
}

const adapter = createAcpAdapter({
  kind: 'opencode',
  name: 'OpenCode',
  resume: 'load',
  fork: true, // session/fork: /btw en una copia de la sesión
  titles: true,
  handshakeTimeoutMs: 60_000,

  async listTargets(): Promise<AgentTarget[]> {
    return [{ id: 'opencode', kind: 'opencode', label: 'OpenCode · IA local', models: readModels() }];
  },

  command(chat) {
    const model = modelFor(chat);
    const delChat = instruccionesDelChat(chat.id);
    return {
      cmd: BIN,
      args: ['acp'],
      env: {
        HOME,
        PATH: `${path.join(HOME, '.local/bin')}:${process.env.PATH || '/usr/local/bin:/usr/bin:/bin'}`,
        IA_PC_URL,
        IA_ASUS_URL,
        IA_PC38_URL,
        IA_INK_URL,
        IA_MAC_URL,
        IA_MACQWEN_URL,
        // Sin skills de Claude ni externas ni el CLAUDE.md: con ellas el prompt pasaba de ~15,7k tokens y llenaba
        // los 24k del 27B desde el primer mensaje (compactaba tras cada paso y soltaba resúmenes en inglés). 13/11/2026
        OPENCODE_DISABLE_CLAUDE_CODE_SKILLS: '1',
        OPENCODE_DISABLE_EXTERNAL_SKILLS: '1',
        OPENCODE_DISABLE_CLAUDE_CODE_PROMPT: '1',
        // modelo por defecto de la sesión (se fusiona con ~/.config/opencode/opencode.json)
        // con JC_PERMISOS=nunca, además, todas las herramientas permitidas (no pide permiso nunca)
        OPENCODE_CONFIG_CONTENT: JSON.stringify({ model, instructions: [INSTRUCCIONES, ...(delChat ? [delChat] : []), ...extrasDelModelo(model)], ...(SIN_PERMISOS ? { permission: { '*': 'allow' } } : {}) }),
      },
      cwd: chat.cwd || HOME,
    };
  },

  desiredModel: modelFor,

  async wakeCheck(chat) {
    const m = machineOf(modelFor(chat));
    if (!m) return null;
    // Si el proxy no contesta enseguida es que está despertando la máquina (la petición ya la despierta).
    const ok = await quickOk(`${m.url}/models`, 2500);
    if (!ok && (await apagada(`${m.url}/models`))) return null; // apagada: no decir «despertando», el error lo explica
    return ok ? null : `Despertando ${m.label}… (la primera vez tarda ${m.url === IA_PC38_URL ? '2-3' : m.url === IA_INK_URL ? '1-2' : m.url === IA_MAC_URL ? '1-3' : m.url === IA_MACQWEN_URL ? '1-2' : '1-4'} min)`;
  },

  retryAfter(raw, chat) {
    const m = machineOf(modelFor(chat));
    if (!m || !/ECONNRESET|ECONNREFUSED|socket|Cannot connect|503|502|fetch failed|timed? ?out/i.test(raw)) return null;
    // esperar a que el proxy diga que la IA está lista (máx. 5 min; 16 el 27B) y reintentar una vez
    return (async () => {
      const t0 = Date.now();
      const max = (m.url === IA_PC38_URL ? 16 : 5) * 60_000; // el 27B carga por la Wi-Fi del ASUS
      while (Date.now() - t0 < max) {
        if (await quickOk(`${m.url}/models`, 15_000)) return true;
        if (await apagada(`${m.url}/models`)) { vistoApagada.set(chat.id, Date.now()); return false; } // no esperar 5 min a una máquina apagada
        await new Promise((r) => setTimeout(r, 5000));
      }
      return false;
    })();
  },

  friendlyError(raw, phase, chat) {
    const m = machineOf(modelFor(chat));
    if (phase === 'handshake') {
      return raw === 'timeout'
        ? 'OpenCode no ha arrancado a tiempo. Vuelve a enviar el mensaje en un momento.'
        : `OpenCode no ha podido abrir la sesión: ${clip(raw, 300)}`;
    }
    if (m && (/IA-APAGADA/.test(raw) || Date.now() - (vistoApagada.get(chat.id) ?? 0) < 60_000)) {
      vistoApagada.delete(chat.id);
      return `${m.label.charAt(0).toUpperCase()}${m.label.slice(1)} está apagada o fuera de la red, así que no puede contestar. Enciéndela (o elige otro modelo arriba) y vuelve a enviar el mensaje.`;
    }
    if (m && /ECONNRESET|ECONNREFUSED|socket|Cannot connect|503|502|fetch failed/i.test(raw)) {
      return `No se ha podido conectar con ${m.label} (puede que esté apagada o aún arrancando). Vuelve a intentarlo en un minuto.\n\nDetalle: ${clip(raw, 300)}`;
    }
    return `Error de OpenCode: ${clip(raw.replace(/^Internal error:\s*/i, ''), 600)}`;
  },
});

export default adapter;
export const opencodeAdapter = adapter;
