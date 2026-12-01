// ¿Está Pau usando ESTE ordenador ahora? Se lo decimos al servidor por el stream para que, si sí, el aviso
// «tu IA ha terminado» no le suene en el móvil (server/src/escritorio.ts).
// Activo = ventana visible y (con actividad de teclado/ratón en los últimos 3 min, o con el foco y sin
// pasar 10 min sin tocar nada). Minimizada u oculta → inactivo al momento. En el móvil no se usa.

const RECIENTE_MS = 3 * 60_000;
const CON_FOCO_MS = 10 * 60_000;

export const esMovil = () => /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);

let ultimaActividad = Date.now();
let estado = false;
const oyentes = new Set<(activo: boolean) => void>();
let iniciado = false;

export function activoAhora(): boolean {
  if (document.visibilityState !== 'visible') return false;
  const quieto = Date.now() - ultimaActividad;
  return quieto < RECIENTE_MS || (document.hasFocus() && quieto < CON_FOCO_MS);
}

function revisar() {
  const a = activoAhora();
  if (a !== estado) { estado = a; for (const f of oyentes) f(a); }
}

function iniciar() {
  if (iniciado) return;
  iniciado = true;
  let ultimoMov = 0;
  const tocar = () => { ultimaActividad = Date.now(); revisar(); };
  const mover = () => { const t = Date.now(); if (t - ultimoMov > 5000) { ultimoMov = t; tocar(); } };
  for (const e of ['keydown', 'pointerdown', 'wheel', 'touchstart'] as const) window.addEventListener(e, tocar, { passive: true, capture: true });
  window.addEventListener('pointermove', mover, { passive: true, capture: true });
  window.addEventListener('focus', tocar);
  window.addEventListener('blur', revisar);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') tocar(); else revisar(); });
  setInterval(revisar, 15_000);
  estado = activoAhora();
}

/** Llama a `f` con el estado actual y cada vez que cambia. Devuelve cómo dejar de escuchar. */
export function alCambiarActividad(f: (activo: boolean) => void): () => void {
  iniciar();
  oyentes.add(f);
  f(estado);
  return () => { oyentes.delete(f); };
}
