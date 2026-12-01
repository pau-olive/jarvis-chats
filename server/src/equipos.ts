// Equipos que la IA (Jarvis) puede controlar desde el servidor, y si están encendidos/conectados AHORA.
// Los PC fijos (HP, ASUS, PC principal) se consultan con su script `<mando> status` (rápido: imprime
// «ready», «offline», etc.). El móvil se sabe por su WebSocket (movil.ts). Se cachea unos segundos para
// no disparar un SSH en cada apertura de Ajustes.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EQUIPOS } from './equipo.ts';
import { estadoMovil } from './movil.ts';

export interface Capacidad { ic: string; t: string; d?: string }
export interface EquipoEstado {
  nombre: string;
  tipo: 'pc' | 'movil';
  /** 'online' encendido/conectado, 'offline' apagado/sin conexión, 'desconocido' no se pudo saber */
  estado: 'online' | 'offline' | 'desconocido';
  detalle?: string;
  capacidades: Capacidad[];
}

// Lo que Jarvis puede hacer en cada tipo de equipo (se despliega bajo el equipo en Ajustes).
const CAP_PC: Capacidad[] = [
  { ic: 'pantalla', t: 'Ver la pantalla', d: 'capturas de lo que hay en el monitor' },
  { ic: 'ventanas', t: 'Abrir programas y ventanas', d: 'lanza apps y las coloca' },
  { ic: 'comandos', t: 'Ejecutar comandos', d: 'PowerShell como administrador' },
  { ic: 'navegador', t: 'Manejar el navegador', d: 'abrir webs y navegar por él' },
  { ic: 'archivos', t: 'Abrir archivos y documentos', d: 'y enseñártelos en pantalla' },
];
const CAP_MOVIL: Capacidad[] = [
  { ic: 'tocar', t: 'Ver la pantalla y tocar', d: 'mira, pulsa y escribe por ti' },
  { ic: 'avisos', t: 'Notificaciones', d: 'las lee y las responde' },
  { ic: 'whatsapp', t: 'WhatsApp y mensajes', d: 'leer y enviar' },
  { ic: 'sms', t: 'SMS', d: 'leer y enviar' },
  { ic: 'llamadas', t: 'Llamadas', d: 'ver y hacer' },
  { ic: 'contactos', t: 'Contactos' },
  { ic: 'calendario', t: 'Calendario', d: 'ver y crear eventos' },
  { ic: 'ubicacion', t: 'Ubicación', d: 'dónde está el móvil' },
  { ic: 'fotos', t: 'Fotos y archivos', d: 'ver y mandar' },
];

const HOME = os.homedir();

function statusDe(mando: string): Promise<EquipoEstado['estado'] & string> {
  // `mando` viene de EQUIPOS como «~/bin/xxx-ctl.sh» (equipos.json); resolvemos el ~.
  const script = mando.replace(/^~(?=\/)/, HOME);
  return new Promise((resolve) => {
    execFile('/bin/bash', [script, 'status'], { timeout: 7000, maxBuffer: 1 << 20 }, (err, stdout) => {
      if (err && (err as NodeJS.ErrnoException).code === 'ENOENT') return resolve('desconocido');
      const out = String(stdout || '').trim().toLowerCase().split(/\s+/)[0] || '';
      if (/^(ready|online|ok|up|encendido|arriba)$/.test(out)) return resolve('online');
      if (/^(offline|off|down|apagado|sin)/.test(out)) return resolve('offline');
      // timeout u otra cosa: si no hubo salida clara, desconocido
      resolve(out ? 'online' : 'desconocido');
    });
  });
}

// Acceso por túnel SSHFS a un PC del evento: Jarvis ve su carpeta compartida (no control total).
const CAP_ARCHIVOS: Capacidad[] = [
  { ic: 'archivos', t: 'Carpeta compartida', d: 'ver y pasar archivos por el túnel' },
];

// Puertos de loopback actualmente escuchando (un solo ss para todos; túneles inversos vivos).
function puertosVivos(): Promise<Set<string>> {
  return new Promise((resolve) => {
    execFile('/bin/bash', ['-c', "ss -tlnH 2>/dev/null | grep -oE '127\\.0\\.0\\.1:[0-9]+' | cut -d: -f2"], { timeout: 4000 }, (_e, out) => {
      resolve(new Set(String(out || '').split('\n').map((s) => s.trim()).filter(Boolean)));
    });
  });
}

// Nombres a medida para los túneles del evento (puerto → nombre); Pau los puede editar.
function nombresTunel(): Record<string, string> {
  try { return JSON.parse(fs.readFileSync(path.join(HOME, '.jarvis-chats', 'enrolar', 'equipos-tunel.json'), 'utf8')); } catch { return {}; }
}

// PCs del evento enrolados para CONTROL (<JC_CONTROL_DIR>/state/evento-pcs.tsv: puerto\tequipo\tusuario\tfecha).
function pcsControl(): [string, string, string, string][] {
  try {
    return fs.readFileSync(path.join(process.env.JC_CONTROL_DIR || path.join(HOME, 'jarvis-control'), 'state', 'evento-pcs.tsv'), 'utf8')
      .split('\n').map((l) => l.split('\t') as [string, string, string, string]).filter((c) => c[0] && c[1]);
  } catch { return []; }
}

// PCs del evento conectados por TÚNEL (control o carpeta compartida). Leemos sus puertos de authorized_keys
// (claves cuyo comentario es de equipo/speakers/evento) y los mostramos si están vivos.
function puertosTunelEvento(): { port: string; comment: string }[] {
  let txt = '';
  try { txt = fs.readFileSync(path.join(HOME, '.ssh', 'authorized_keys'), 'utf8'); } catch { return []; }
  const out: { port: string; comment: string }[] = [];
  for (const line of txt.split('\n')) {
    if (!line.trim() || line.trim().startsWith('#')) continue;
    if (line.includes('evento-tunel.sh')) continue; // esos ya los da pcsControl() por el .tsv
    const comment = line.trim().split(/\s+/).pop() || '';
    if (!/equipo|speaker|evento/i.test(comment)) continue;
    for (const mm of line.matchAll(/permitlisten="127\.0\.0\.1:(\d+)"/g)) out.push({ port: mm[1], comment });
  }
  return out;
}

async function pcsEnrolados(): Promise<EquipoEstado[]> {
  const vivos = await puertosVivos();
  const nombres = nombresTunel();
  const out: EquipoEstado[] = [];
  const puestos = new Set<string>();

  // 1) Los enrolados para control (admin) del .tsv
  for (const [port, host, user, fecha] of pcsControl()) {
    const p = port.trim(); puestos.add(p);
    const on = vivos.has(p);
    out.push({
      nombre: nombres[p] || host.trim(),
      tipo: 'pc',
      estado: on ? 'online' : 'offline',
      detalle: on ? `del evento · control admin${user?.trim() ? ` · ${user.trim()}` : ''}` : `del evento · sin conexión${fecha ? ` (visto ${fecha.trim()})` : ''}`,
      capacidades: CAP_PC,
    });
  }

  // 2) Los conectados por túnel de carpeta compartida (speakers/equipos del evento) que estén vivos
  for (const { port, comment } of puertosTunelEvento()) {
    if (puestos.has(port) || !vivos.has(port)) continue;
    puestos.add(port);
    const apodo = comment.replace(/^tunel-casa-/, '').replace(/[-_]+/g, ' ').trim();
    out.push({
      nombre: nombres[port] || `PC del evento (${apodo})`,
      tipo: 'pc',
      estado: 'online',
      detalle: 'del evento · carpeta compartida',
      capacidades: CAP_ARCHIVOS,
    });
  }
  return out;
}

let cache: { at: number; datos: EquipoEstado[] } | null = null;

export async function equiposControlados(): Promise<EquipoEstado[]> {
  if (cache && Date.now() - cache.at < 15_000) return cache.datos;

  const fijos = Object.values(EQUIPOS);
  const [pcs, enrolados] = await Promise.all([
    Promise.all(fijos.map(async (e) => ({ nombre: e.nombre, tipo: 'pc', estado: await statusDe(e.mando), capacidades: CAP_PC } as EquipoEstado))),
    pcsEnrolados(),
  ]);

  // El móvil, por su WebSocket vivo.
  const mv = estadoMovil().conectados;
  const nombreMv = mv.length ? String((mv[0] as { nombre?: unknown }).nombre ?? '') : '';
  const movil: EquipoEstado = mv.length
    ? { nombre: `Móvil${nombreMv ? ` (${nombreMv})` : ''}`, tipo: 'movil', estado: 'online', detalle: 'app Jarvis conectada', capacidades: CAP_MOVIL }
    : { nombre: 'Móvil Android', tipo: 'movil', estado: 'offline', detalle: 'app sin conectar ahora', capacidades: CAP_MOVIL };

  const datos = [...pcs, ...enrolados, movil];
  cache = { at: Date.now(), datos };
  return datos;
}
