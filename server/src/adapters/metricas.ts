// Velocidad de cada respuesta de la IA (tok/s), para la línea «⚡ N tok/s · tokens · s» de debajo del mensaje.
//
// Tokens: la cifra REAL que da cada agente cuando la hay (Claude: usage.output_tokens de cada llamada a la API;
// Codex: thread/tokenUsage/updated; OpenCode/ACP: usage.outputTokens de la respuesta a session/prompt). Si no la hay,
// se estima a partir de los caracteres recibidos y se marca `estimado` (la app lo pinta con «≈»).
//
// Tiempo de generación: solo lo que el modelo pasa ESCRIBIENDO, no lo que tardan las herramientas ni lo que tarda en
// leer el prompt. Para los agentes en streaming de texto (OpenCode, Codex) se cuentan los tramos con trozos llegando
// seguidos; un hueco de más de HUECO_MS entre dos trozos corta el tramo (herramientas, lectura del contexto…).
import type { MsgMetrics } from '../../../shared/types.ts';

const HUECO_MS = 2500;
/** caracteres por token para estimar (texto mezclado español/código) */
const CHARS_POR_TOKEN = 3.6;

/** Reloj de generación por turno (serializable: va dentro del estado del adaptador) */
export interface GenClock {
  /** ms ya cerrados de tramos anteriores */
  ms: number;
  /** inicio y último trozo del tramo abierto */
  t0?: number;
  tLast?: number;
  /** caracteres recibidos (para estimar si no hay tokens reales) */
  chars: number;
  /** media de ms entre trozos dentro de un tramo (para atribuir tiempo al primer trozo de cada tramo) */
  paso?: number;
  pasos?: number;
}

export function newClock(): GenClock { return { ms: 0, chars: 0 }; }

/** Llega un trozo de texto (o pensamiento) del modelo. */
export function tick(g: GenClock, chars: number, now = Date.now()): void {
  if (g.tLast == null || g.t0 == null) {
    g.t0 = now;
  } else {
    const d = now - g.tLast;
    if (d > HUECO_MS) {
      // cierra el tramo anterior y abre otro; el primer trozo del nuevo tramo se generó durante el hueco:
      // se le atribuye el paso medio entre trozos (si no, un tramo de un solo trozo daría una velocidad infinita)
      g.ms += g.tLast - g.t0 + (g.paso ?? 0);
      g.t0 = now;
    } else {
      g.pasos = (g.pasos ?? 0) + 1;
      g.paso = (g.paso ?? d) + (d - (g.paso ?? d)) / g.pasos;
    }
  }
  g.tLast = now;
  g.chars += chars;
}

export function clockMs(g: GenClock): number {
  return g.ms + (g.t0 != null && g.tLast != null ? g.tLast - g.t0 + (g.paso ?? 0) : 0);
}

/** Calcula las métricas del turno; undefined si hay demasiado poco para dar una cifra con sentido. */
export function metricas(outTokens: number | undefined, genMs: number, chars: number, totalMs?: number): MsgMetrics | undefined {
  const estimado = !(outTokens && outTokens > 0);
  const tokens = estimado ? Math.round(chars / CHARS_POR_TOKEN) : outTokens!;
  if (tokens < 8 || genMs < 300) return undefined;
  const genSeconds = genMs / 1000;
  const m: MsgMetrics = { outTokens: tokens, genSeconds: Math.round(genSeconds * 10) / 10, tokPerSec: Math.round((tokens / genSeconds) * 10) / 10 };
  if (totalMs && totalMs > 0) m.totalSeconds = Math.round(totalMs / 100) / 10;
  if (estimado) m.estimado = true;
  return m;
}
