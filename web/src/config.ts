// Único sitio donde se decide a qué backend se habla.
// La APK y la app de Windows usan esta URL fija (VITE_BACKEND_URL al compilar la web).
export const BACKEND_REMOTO = ((import.meta.env.VITE_BACKEND_URL as string | undefined) || 'https://chats.example.com').replace(/\/$/, '');
/** Carpeta pública de descargas (APK, instalador de Windows y sus version.json), servida por nginx. */
export const RUTA_DESCARGAS = '/descargas';

function esEmpaquetada(): boolean {
  const { protocol, hostname } = window.location;
  if (protocol === 'capacitor:' || protocol === 'file:') return true;
  // Capacitor en Android sirve la web empaquetada desde https://localhost
  if (hostname === 'localhost' && protocol === 'https:' && !window.location.port) return true;
  return false;
}

const FORZADA = (import.meta.env.VITE_API_BASE as string | undefined)?.replace(/\/$/, '');
const EMPAQUETADA = !FORZADA && esEmpaquetada();

/** Base HTTP del backend, sin barra final. Puede cambiar en marcha (ver elegirBackend): léela siempre en el momento. */
export let API_BASE: string = FORZADA || (EMPAQUETADA ? BACKEND_REMOTO : window.location.origin);
export let WS_BASE = API_BASE.replace(/^http/, 'ws');

// ---- Respaldo cuando el dominio principal está bloqueado (p. ej. cortafuegos que vetan «Dynamic DNS») ----
// El servidor publica en /api/alternativas otras direcciones suyas (túnel de Cloudflare, server/tunel-url.sh).
// Se guardan cada vez que se conecta; si la principal no responde, se prueba con ellas.
const CLAVE_ALT = 'jc.alternativas';
const leerAlt = (): string[] => {
  try { const a = JSON.parse(localStorage.getItem(CLAVE_ALT) || '[]'); return Array.isArray(a) ? a.filter((x) => typeof x === 'string') : []; } catch { return []; }
};
const guardarAlt = (a: string[]) => { try { localStorage.setItem(CLAVE_ALT, JSON.stringify(a.slice(0, 4))); } catch { /* */ } };

function fijar(base: string) {
  API_BASE = base;
  WS_BASE = base.replace(/^http/, 'ws');
}

/** Pide /api/alternativas a `base`; si responde, devuelve la lista (y así se sabe que esa base funciona). */
async function sondear(base: string, ms: number): Promise<string[] | null> {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), ms);
  try {
    const r = await fetch(`${base}/api/alternativas`, { cache: 'no-store', signal: ctl.signal });
    if (!r.ok) return null;
    const j = await r.json() as { bases?: unknown };
    return Array.isArray(j.bases) ? j.bases.filter((b): b is string => typeof b === 'string' && /^https:\/\//.test(b)) : [];
  } catch { return null; } finally { clearTimeout(t); }
}

let enCurso: Promise<void> | null = null;
/**
 * Solo en la APK: prueba la principal y, si no responde, las alternativas guardadas; se queda con la primera
 * que conteste. Sin red no cambia nada. En el navegador la web habla siempre con su propio origen.
 */
export function elegirBackend(): Promise<void> {
  if (!EMPAQUETADA) return Promise.resolve();
  enCurso ??= (async () => {
    const principal = await sondear(BACKEND_REMOTO, 5000);
    if (principal) { fijar(BACKEND_REMOTO); if (principal.length) guardarAlt(principal); return; }
    const alts = leerAlt();
    if (!alts.length) return;
    // todas a la vez: gana la primera que responda
    const ganadora = await new Promise<{ base: string; lista: string[] } | null>((ok) => {
      let quedan = alts.length;
      for (const b of alts) {
        void sondear(b, 8000).then((l) => {
          if (l) ok({ base: b, lista: l });
          else if (--quedan === 0) ok(null);
        });
      }
    });
    if (ganadora) { fijar(ganadora.base); if (ganadora.lista.length) guardarAlt(ganadora.lista); }
  })().finally(() => { enCurso = null; });
  return enCurso;
}

/** Modo demo sin backend: ?mock=1 o VITE_MOCK=1 */
export const MOCK: boolean =
  new URLSearchParams(window.location.search).get('mock') === '1' || import.meta.env.VITE_MOCK === '1';
