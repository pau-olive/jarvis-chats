// Enrolar un PC nuevo al control de Jarvis: el paquete Jarvis-Evento.zip (lleva OpenSSH dentro y, al
// abrirlo con doble clic en Windows, deja el PC marcando a casa por túnel inverso; ver bin/evento-ctl.sh).
//  - La app lo baja autenticada por GET /api/enrolar-pc.
//  - Para vincular OTRO PC (que no tiene sesión), la app pide un ENLACE con un código no adivinable
//    (GET /api/enrolar-info) que se abre en el PC nuevo y descarga el zip sin login (GET /api/vincular?c=).
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { config } from './config.ts';

const DIR = () => path.join(config.dataDir, 'enrolar');
export const zipPath = () => path.join(DIR(), 'Jarvis-Evento.zip');
const CODE_FILE = () => path.join(DIR(), 'pair.code');

export const zipDisponible = () => { try { return fs.statSync(zipPath()).isFile(); } catch { return false; } };

/** Código estable (no adivinable) del enlace de emparejamiento; se crea la primera vez. */
export function codigoVincular(): string {
  try { const c = fs.readFileSync(CODE_FILE(), 'utf8').trim(); if (c.length >= 24) return c; } catch { /* lo creamos */ }
  const c = crypto.randomBytes(18).toString('hex');
  fs.mkdirSync(DIR(), { recursive: true });
  fs.writeFileSync(CODE_FILE(), c, { mode: 0o600 });
  return c;
}

/** Lo rota (invalida el enlace anterior). */
export function rotarCodigo(): string {
  fs.mkdirSync(DIR(), { recursive: true });
  const c = crypto.randomBytes(18).toString('hex');
  fs.writeFileSync(CODE_FILE(), c, { mode: 0o600 });
  return c;
}

export const codigoOk = (c: string | null | undefined) => {
  if (!c) return false;
  const real = codigoVincular();
  const a = Buffer.from(c); const b = Buffer.from(real);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
};

/** Enlace público para abrir en el PC nuevo. */
export const enlaceVincular = () => `${config.publicUrl}/api/vincular?c=${codigoVincular()}`;
