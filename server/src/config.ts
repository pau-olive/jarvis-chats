import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const HOME = os.homedir();
const here = path.dirname(fileURLToPath(import.meta.url));

function firstExisting(cands: string[]): string {
  for (const c of cands) if (fs.existsSync(path.join(c, 'index.html'))) return c;
  return cands[0];
}

export const config = {
  home: HOME,
  port: Number(process.env.JC_PORT || 3330),
  publicUrl: (process.env.JC_PUBLIC_URL || 'http://localhost:3330').replace(/\/+$/, ''),
  host: process.env.JC_HOST || '127.0.0.1',
  password: process.env.JC_PASSWORD || '',
  tokens: (process.env.JC_TOKENS || '').split(/[\s,]+/).filter(Boolean),
  idleMin: Number(process.env.JC_IDLE_MIN || 30),
  dataDir: process.env.JC_DATA_DIR || path.join(HOME, '.jarvis-chats'),
  serverDir: path.resolve(here, '..'),
  runnerPath: path.join(here, 'runner.mjs'),
  webDir: process.env.JC_WEB_DIR || firstExisting([
    path.resolve(here, '../../web/dist'),
    path.resolve(here, '../../dist/web'),
    path.resolve(here, '../web/dist'),
  ]),
  tmuxSocket: process.env.JC_TMUX_SOCKET || 'jarvis-chats',
  nodeBin: process.execPath,
  defaultCwd: HOME,
};

export const chatsDir = () => path.join(config.dataDir, 'chats');
export const chatDir = (id: string) => path.join(config.dataDir, 'chats', id);

// ---- Adjuntos (documentos, y lo que suban otras funcionalidades como imágenes): misma carpeta por chat ----
export const attachmentsDir = (id: string) => path.join(chatDir(id), 'attachments');
/** carpeta de SALIDA de un chat: lo que una IA deje aquí le llega a Pau como documento descargable (sin límite de tamaño) */
export const salidaDir = (id: string) => path.join(chatDir(id), 'salida');

fs.mkdirSync(chatsDir(), { recursive: true, mode: 0o700 });
