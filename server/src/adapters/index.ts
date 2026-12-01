// Registro de adaptadores. `claude` va siempre; `codex`, `opencode` y `jarvis` se cargan
// con import dinámico y, si faltan o fallan, el backend arranca igual sin ellos.
//
// Contrato extra para los adaptadores (además de AgentAdapter de shared/types.ts):
//  - El GESTOR emite el mensaje del usuario (message.upsert role 'user') antes de llamar a
//    sendUserMessage; el adaptador NO debe emitirlo (si lo hace, se descarta el duplicado).
//  - `ctx.state` se guarda en disco junto al chat (debe ser JSON serializable) y se restaura
//    tras reiniciar el backend, para seguir procesando out.jsonl donde se quedó.
//  - El chat se considera «con turno en curso» mientras su estado sea running, waiting_* o
//    waking_model: el cierre por inactividad solo ocurre en 'idle' o 'error'.
//  - Opcional: `listNative?(): Promise<NativeItem[]>` para listar conversaciones nativas
//    (p. ej. hilos de Codex) en el historial; ver history.ts.
import type { AgentAdapter, AgentKind, AgentTarget } from '../../../shared/types.ts';
import { claudeAdapter } from './claude.ts';

export const adapters = new Map<AgentKind, AgentAdapter>();
adapters.set('claude', claudeAdapter);

const OPTIONAL: AgentKind[] = ['codex', 'opencode', 'jarvis'];
export const adapterErrors: Record<string, string> = {};

export async function loadAdapters(): Promise<void> {
  for (const name of OPTIONAL) {
    try {
      const mod: any = await import(`./${name}.ts`);
      const a: AgentAdapter | undefined = mod.default ?? mod[`${name}Adapter`] ?? mod.adapter ??
        Object.values(mod).find((v: any) => v && typeof v === 'object' && v.kind === name && typeof v.command === 'function');
      if (!a || typeof a.command !== 'function') throw new Error('no exporta un AgentAdapter');
      adapters.set(name, a);
      console.log(`[adapters] ${name} cargado`);
    } catch (e: any) {
      adapterErrors[name] = e?.code === 'ERR_MODULE_NOT_FOUND' && String(e.message).includes(`${name}.ts`) ? 'no instalado' : String(e?.message || e);
      console.warn(`[adapters] ${name} no disponible: ${adapterErrors[name]}`);
    }
  }
}

/** Resuelve el adaptador para un id de destino ('claude:principal', 'codex', 'opencode', 'jarvis'). */
export function adapterFor(agentId: string): AgentAdapter | undefined {
  const kind = agentId.split(':')[0] as AgentKind;
  return adapters.get(kind);
}

let targetsCache: { at: number; list: AgentTarget[] } | null = null;

export async function listTargets(force = false): Promise<AgentTarget[]> {
  if (!force && targetsCache && Date.now() - targetsCache.at < 60_000) return targetsCache.list;
  const order: AgentKind[] = ['claude', 'codex', 'opencode', 'jarvis'];
  const lists = await Promise.all(order.map(async (k) => {
    const a = adapters.get(k);
    if (!a) return [];
    try {
      return await Promise.race([
        a.listTargets(),
        new Promise<AgentTarget[]>((_, rej) => setTimeout(() => rej(new Error('timeout')), 8000)),
      ]);
    } catch (e) {
      console.warn(`[adapters] listTargets ${k}:`, (e as Error).message);
      return [];
    }
  }));
  const list = lists.flat();
  targetsCache = { at: Date.now(), list };
  return list;
}

export function targetLabelSync(agentId: string): string {
  const t = targetsCache?.list.find((x) => x.id === agentId);
  if (t) return t.label;
  const [k, acc] = agentId.split(':');
  const names: Record<string, string> = { claude: 'Claude', codex: 'Codex', opencode: 'OpenCode', jarvis: 'Jarvis' };
  return acc ? `${names[k] || k} · ${acc}` : names[k] || k;
}
