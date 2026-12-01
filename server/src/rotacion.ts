// Rotación automática de cuentas de Claude (Pau, 29/11/2026): si la cuenta de un chat se queda sin cupo (5 h o semanal),
// el chat pasa solo a la siguiente cuenta con cupo y sigue; y un chat nuevo no arranca en una cuenta ya agotada.
// Orden: las de JC_CLAUDE_ROTACION (nombres separados por comas) → la de ~/.claude → cualquier otra.
// Se enciende/apaga en Ajustes → Uso de Claude. Encendida por defecto.
import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.ts';
import { claudeAccounts } from './adapters/claude.ts';
import { limitesDe } from './limites.ts';
import { agotadaEnCache } from './usage.ts';

const FICHERO = () => path.join(config.dataDir, 'rotacion-cuentas.json');
let prefs: { activa: boolean } | null = null;

export function preferenciasRotacion(): { activa: boolean } {
  if (!prefs) {
    try { prefs = { activa: JSON.parse(fs.readFileSync(FICHERO(), 'utf8')).activa !== false }; }
    catch { prefs = { activa: true }; }
  }
  return prefs;
}
export function guardarPreferenciasRotacion(p: { activa?: unknown }) {
  prefs = { activa: p.activa !== false };
  try { fs.writeFileSync(FICHERO(), JSON.stringify(prefs)); } catch { /* se queda en memoria */ }
  return prefs;
}

const PREFERENCIA = (process.env.JC_CLAUDE_ROTACION || '').split(/[\s,]+/).filter(Boolean);
/** Cuentas en el orden de rotación. */
export function ordenCuentas(): string[] {
  const todas = claudeAccounts();
  const def = todas.find((a) => a.isDefault)?.name;
  const nombres = todas.map((a) => a.name);
  const orden = [...PREFERENCIA.filter((n) => nombres.includes(n)), ...(def ? [def] : [])];
  for (const n of nombres) if (!orden.includes(n)) orden.push(n);
  return orden;
}

/** La cuenta está sin cupo ahora mismo (lo delató un error de límite o la API la da al 100 %). */
export function cuentaAgotada(name: string, now = Date.now()): boolean {
  return Object.keys(limitesDe(name, now)).length > 0 || agotadaEnCache(name, now);
}

/** Siguiente cuenta con cupo después de `actual` (sin volver a ella). null = no queda ninguna. */
export function siguienteCuenta(actual: string, excluir: string[] = []): string | null {
  const orden = ordenCuentas();
  const i = Math.max(0, orden.indexOf(actual));
  for (let k = 1; k < orden.length; k++) {
    const n = orden[(i + k) % orden.length];
    if (n !== actual && !excluir.includes(n) && !cuentaAgotada(n)) return n;
  }
  return null;
}

/** Para un chat nuevo: la cuenta pedida si tiene cupo; si no (y la rotación está activa), la siguiente que tenga. */
export function cuentaParaChatNuevo(pedida: string): string {
  if (!preferenciasRotacion().activa || !cuentaAgotada(pedida)) return pedida;
  return siguienteCuenta(pedida) ?? pedida;
}
