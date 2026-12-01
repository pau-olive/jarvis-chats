// ¿Está Pau usando Jarvis en un ordenador AHORA? Si sí, el aviso «tu IA ha terminado» no se manda al móvil
// (ya lo está viendo en la pantalla grande).
//
// Cada cliente de escritorio (web en un navegador o app de Windows/Electron) dice por su stream (/api/stream)
// {type:'actividad', activo} al cambiar y con un latido cada ~30 s mientras está activo. «Activo» lo decide el
// cliente (web/src/actividad.ts): ventana visible y con actividad de teclado/ratón en los últimos ~3 min
// (o con el foco puesto, hasta 10 min sin tocar nada). Minimizada, oculta o abandonada → inactivo.
// Los clientes Android/iOS (APK o navegador del móvil) no cuentan: el móvil ya sabe si se está mirando a sí mismo.
import fs from 'node:fs';
import path from 'node:path';
import type { IncomingMessage } from 'node:http';
import { config } from './config.ts';

/** Un «activo» sin latido durante este tiempo caduca (pestaña congelada, red caída sin cerrar el socket…). */
const CADUCA_MS = 75_000;

interface Cliente { equipo: string; activo: boolean; visto: number }
const clientes = new Map<object, Cliente>();

export const esMovilUA = (ua: string) => /Android|iPhone|iPad|iPod/i.test(ua);

/** Nombre legible del equipo para el registro: hostname de la app de Windows, o el navegador. */
export function equipoCorto(req: IncomingMessage): string {
  const ua = String(req.headers['user-agent'] || '');
  const host = ua.match(/JarvisEquipo\/([^\s;)]+)/)?.[1];
  if (host) return `app Windows ${host}`;
  if (/Electron\//.test(ua)) return 'app Windows';
  return 'navegador';
}

export function actividad(clave: object, equipo: string, activo: boolean) {
  clientes.set(clave, { equipo, activo: !!activo, visto: Date.now() });
}
export function olvidar(clave: object) { clientes.delete(clave); }

/** El primer cliente de escritorio activo (o undefined si no hay ninguno). */
export function escritorioActivo(): string | undefined {
  const ahora = Date.now();
  for (const c of clientes.values()) if (c.activo && ahora - c.visto < CADUCA_MS) return c.equipo;
  return undefined;
}

// ---- preferencia: «Avisar al móvil aunque esté usando el ordenador» (por defecto, no) ----
const fichero = () => path.join(config.dataDir, 'avisos.json');
let prefs: { avisarSiempre: boolean } | null = null;
export function preferenciasAvisos(): { avisarSiempre: boolean } {
  if (!prefs) {
    try { prefs = { avisarSiempre: JSON.parse(fs.readFileSync(fichero(), 'utf8')).avisarSiempre === true }; }
    catch { prefs = { avisarSiempre: false }; }
  }
  return prefs;
}
export function guardarPreferenciasAvisos(p: { avisarSiempre?: unknown }) {
  prefs = { avisarSiempre: p.avisarSiempre === true };
  fs.writeFileSync(fichero(), JSON.stringify(prefs) + '\n', { mode: 0o600 });
  return prefs;
}

export function estadoEscritorio() {
  const ahora = Date.now();
  return {
    activo: escritorioActivo() ?? null,
    clientes: [...clientes.values()].map((c) => ({ equipo: c.equipo, activo: c.activo && ahora - c.visto < CADUCA_MS, hace: Math.round((ahora - c.visto) / 1000) })),
    ...preferenciasAvisos(),
  };
}
