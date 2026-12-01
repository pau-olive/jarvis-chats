// Estado del servidor de casa (RAM, swap, procesos de los chats). Se sondea cada 10 s mientras la app está visible.
import { create } from 'zustand';
import type { SystemInfo } from '../../shared/types';
import { api } from './api';
import { toast } from './toast';

interface S {
  info: SystemInfo | null;
  open: boolean;
  /** chats a los que se ha pedido cerrar (el proceso tarda unos segundos en irse) */
  closing: Record<string, number>;
  setOpen(v: boolean): void;
  refresh(): Promise<void>;
  stop(ids: string[]): Promise<void>;
}

export const useSystem = create<S>((set, get) => ({
  info: null,
  open: false,
  closing: {},
  setOpen: (open) => { set({ open }); if (open) void get().refresh(); },
  refresh: async () => {
    try {
      const info = await api.system();
      const prev = get().info;
      if (prev && info.at < prev.at) return; // respuesta vieja que llega tarde (sondeos solapados)
      const vivos = new Set(info.chats.map((c) => c.chatId));
      const closing = { ...get().closing };
      for (const id of Object.keys(closing)) if (!vivos.has(id) || Date.now() - closing[id] > 60_000) delete closing[id];
      set({ info, closing });
    } catch { /* sin conexión: se conserva el último dato */ }
  },
  stop: async (ids) => {
    const now = Date.now();
    set((s) => ({ closing: { ...s.closing, ...Object.fromEntries(ids.map((id) => [id, now])) } }));
    const r = await Promise.allSettled(ids.map((id) => api.stopChat(id)));
    const fallos = r.filter((x) => x.status === 'rejected') as PromiseRejectedResult[];
    if (fallos.length) {
      toast(fallos.length === ids.length && ids.length === 1 ? (fallos[0].reason as Error).message : `No se pudieron cerrar ${fallos.length}`);
      set((s) => { const c = { ...s.closing }; ids.forEach((id) => delete c[id]); return { closing: c }; });
    } else toast(ids.length === 1 ? 'Cerrando el proceso del chat' : `Cerrando ${ids.length} procesos`);
    setTimeout(() => void get().refresh(), 2500);
  },
}));

export type Nivel = 'ok' | 'warn' | 'danger';
export const pctUso = (i: SystemInfo) => (i.mem.total ? i.mem.used / i.mem.total : 0);
export const nivelRam = (p: number): Nivel => (p >= 0.85 ? 'danger' : p >= 0.7 ? 'warn' : 'ok');
export const swapLlena = (i: SystemInfo) => i.swap.total > 0 && i.swap.used / i.swap.total >= 0.9;
export const ramBaja = (i: SystemInfo | null) => !!i && i.mem.total > 0 && i.mem.available / i.mem.total < 0.15;

export function gb(b: number, dec = 1): string {
  const v = b / 1024 ** 3;
  return v.toLocaleString('es-ES', { minimumFractionDigits: v >= 10 ? 0 : dec, maximumFractionDigits: v >= 10 ? 0 : dec });
}
export function tam(b: number): string {
  return b >= 1024 ** 3 ? `${gb(b)} GB` : `${Math.round(b / 1024 ** 2)} MB`;
}

/**
 * Aviso (no bloquea) si la RAM disponible está por debajo del 15 % y el envío va a arrancar un proceso nuevo.
 * `chatId` indefinido = chat nuevo (siempre arranca proceso).
 */
export function avisarSiRamBaja(chatId?: string) {
  const { info } = useSystem.getState();
  if (!ramBaja(info)) return;
  if (chatId && info!.chats.some((c) => c.chatId === chatId)) return; // ya tiene proceso: no arranca otro
  toast(`Poca RAM en el servidor (${gb(info!.mem.available)} GB libres). Cierra chats inactivos si va lento.`, {
    label: 'Ver', run: () => useSystem.getState().setOpen(true),
  });
}
