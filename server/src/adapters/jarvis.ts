// Adaptador de Jarvis (asistente OpenClaw de Pau) vía ACP con ~/.local/bin/jarvis-acp.
//
// jarvis-acp lanza `openclaw acp --session agent:main:main` (el MISMO chat que su Telegram/WhatsApp)
// y vacía `mcpServers`. Siempre se abre con session/new: la sesión del gateway es fija, así que no
// hace falta (ni conviene: reproduciría todo el historial) un session/load.
// Si el gateway (puerto 18789) no responde, se muestra un error amable.
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type { AgentTarget } from '../../../shared/types.ts';
import { clip, createAcpAdapter } from './acp.ts';

const HOME = process.env.HOME || os.homedir();
const BIN = process.env.JC_JARVIS_ACP_BIN || path.join(HOME, '.local/bin/jarvis-acp');
const GATEWAY_PORT = Number(process.env.JC_JARVIS_GATEWAY_PORT || 18789);

/** ¿Acepta conexiones el gateway de OpenClaw? */
export function gatewayUp(timeoutMs = 2000): Promise<boolean> {
  return new Promise((resolve) => {
    const s = net.connect({ host: '127.0.0.1', port: GATEWAY_PORT });
    const done = (v: boolean) => { s.destroy(); resolve(v); };
    s.setTimeout(timeoutMs, () => done(false));
    s.once('connect', () => done(true));
    s.once('error', () => done(false));
  });
}

const GATEWAY_DOWN = 'Jarvis no responde ahora mismo: su gateway (puerto 18789 del servidor de casa) parece caído. Prueba otra vez en un rato.';

const adapter = createAcpAdapter({
  kind: 'jarvis',
  name: 'Jarvis',
  resume: 'new',
  titles: false, // el título de la sesión es «agent:main:main»: no sirve
  handshakeTimeoutMs: 120_000, // openclaw acp tarda en arrancar con el servidor cargado (11/11: >30 s con load 55)

  async listTargets(): Promise<AgentTarget[]> {
    return [{ id: 'jarvis', kind: 'jarvis', label: 'Jarvis', models: [] }];
  },

  command(chat) {
    return {
      cmd: BIN,
      args: [],
      env: { HOME, PATH: `${path.join(HOME, '.local/bin')}:${process.env.PATH || '/usr/local/bin:/usr/bin:/bin'}` },
      cwd: chat.cwd || HOME,
    };
  },

  async friendlyError(raw, phase) {
    if (!(await gatewayUp())) return GATEWAY_DOWN;
    if (phase === 'handshake') {
      return raw === 'timeout'
        ? 'Jarvis no ha contestado a tiempo al abrir la conversación. Vuelve a intentarlo en un momento.'
        : `Jarvis no ha podido abrir la conversación: ${clip(raw, 300)}`;
    }
    if (/\b429\b|rate.?limit|too many requests|quota/i.test(raw)) {
      return `El proveedor de modelos de Jarvis está limitando las peticiones (429). Prueba en unos minutos.\n\nDetalle: ${clip(raw, 300)}`;
    }
    return `Error de Jarvis: ${clip(raw.replace(/^Internal error:\s*/i, ''), 600)}`;
  },
});

// Aviso temprano: si al arrancar el gateway está caído, decirlo sin esperar al timeout del handshake.
const baseStart = adapter.onStart!.bind(adapter);
adapter.onStart = (ctx) => {
  baseStart(ctx);
  void gatewayUp().then((up) => {
    if (up) return;
    const st = ctx.state as { phase?: string; q?: string[] };
    if (st.phase === 'ready' || st.phase === 'failed') return;
    const hadQueue = (st.q?.length ?? 0) > 0;
    st.phase = 'failed'; // evita el segundo aviso del timeout; el siguiente mensaje reintenta el handshake
    st.q = [];
    ctx.emit({ type: 'message.upsert', message: { id: `e-${Date.now().toString(36)}`, role: 'system', createdAt: Date.now(), parts: [{ type: 'error', text: GATEWAY_DOWN }] } });
    ctx.setStatus(hadQueue ? 'error' : 'idle', 'Gateway de Jarvis caído');
  });
};

export default adapter;
export const jarvisAdapter = adapter;
