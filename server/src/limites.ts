// Límites de uso que se han visto en un error REAL de Claude («You've hit your 5-hour limit · resets 2:10pm»).
//
// Por qué hace falta esto: la API solo manda la cabecera `anthropic-ratelimit-unified-5h-*` cuando esa ventana ya
// está alta (es la «representative-claim»); mientras va holgada solo manda la semanal. En las cuentas que van con
// `claude setup-token` (cuentas extra) no hay otra vía: su token tiene scope user:inference, así que /api/oauth/usage
// —el único sitio que da siempre las dos ventanas— responde 429/403. Conclusión (13/11/2026): esas cuentas SÍ tienen
// límite de 5 h; lo que pasaba es que no se veía. Cuando un chat se para por el límite, se apunta aquí y el uso de
// esa cuenta sale al 100 % hasta la hora de reinicio.
import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.ts';
import { horaReinicio } from './paradas.ts';
import { writeJsonAtomic } from './util.ts';

export type Ventana = 'five_hour' | 'seven_day';
type Mapa = Record<string, Partial<Record<Ventana, number>>>;

const FICHERO = () => path.join(config.dataDir, 'limites-uso.json');
let mapa: Mapa | undefined;

function cargar(): Mapa {
  if (!mapa) {
    try { mapa = JSON.parse(fs.readFileSync(FICHERO(), 'utf8')) as Mapa; } catch { mapa = {}; }
  }
  return mapa;
}
const guardar = () => { try { writeJsonAtomic(FICHERO(), cargar()); } catch { /* da igual: es solo una ayuda */ } };

/** Qué ventana se agotó según el texto del error. «session limit» es el nombre que le da la cuenta por defecto a la de 5 h. */
export function ventanaDeTexto(texto: string): Ventana | null {
  const t = texto.toLowerCase();
  if (/week|weekly|semanal|7.?day|7 d[ií]as/.test(t)) return 'seven_day';
  if (/5-hour|five.?hour|5 horas|\b5 ?h\b|session limit|límite de sesión|limite de sesion/.test(t)) return 'five_hour';
  return null;
}

/** Apunta el límite que delata un error de parada (solo si trae hora de reinicio y es futura). */
export function anotarLimite(account: string | undefined, texto: string, now = Date.now()): void {
  if (!account) return;
  const w = ventanaDeTexto(texto);
  const until = horaReinicio(texto, now);
  if (!w || !until || until <= now) return;
  const m = cargar();
  const dela = m[account] ?? (m[account] = {});
  if (dela[w] === until) return;
  dela[w] = until;
  guardar();
}

/** Límites de esa cuenta que siguen vigentes (los vencidos se olvidan). */
export function limitesDe(account: string, now = Date.now()): Partial<Record<Ventana, number>> {
  const dela = cargar()[account];
  if (!dela) return {};
  let cambio = false;
  for (const k of Object.keys(dela) as Ventana[]) if (!dela[k] || dela[k]! <= now) { delete dela[k]; cambio = true; }
  if (cambio) guardar();
  return { ...dela };
}

/** La API ya da el dato de esa ventana (y manda sobre lo apuntado): se olvida el límite visto. */
export function olvidarLimite(account: string, w: Ventana): void {
  const dela = cargar()[account];
  if (!dela || dela[w] == null) return;
  delete dela[w];
  guardar();
}
