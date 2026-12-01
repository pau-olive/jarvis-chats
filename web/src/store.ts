import { create } from 'zustand';
import type { AgentTarget, ChatGroup, ChatStatus, ChatSummary, Message, Part, StreamEvent } from '../../shared/types';
import { api, type ConnState, type UsageInfo } from './api';

export type FiltroGrupo = 'todos' | ChatGroup;
const GRUPO_KEY = 'jc.grupo';
function leerGrupo(): FiltroGrupo {
  try { const g = localStorage.getItem(GRUPO_KEY); if (g === 'personal' || g === 'trabajo') return g; } catch { /* */ }
  return 'personal'; // solo hay dos grupos: Personal o Trabajo (sin «Todos», decisión de Pau)
}

interface MsgState { items: Message[]; hasMore: boolean; loaded: boolean; loadingOlder?: boolean; /** tarjetas de subagentes de mensajes aún no cargados (más antiguos) */ subViejos?: Part[] }

interface State {
  chats: Record<string, ChatSummary>;
  /** ids traídos por la paginación (para saber hasta dónde hemos cargado) */
  nextCursor: string | null;
  listLoaded: boolean;
  messages: Record<string, MsgState>;
  agents: AgentTarget[];
  /** uso de cada cuenta de Claude (5 h y semana), por nombre de cuenta */
  uso: Record<string, UsageInfo>;
  /** ms de la última consulta de uso lanzada (para no repetirla a cada rato) */
  usoAt: number;
  conn: ConnState;
  seq: number;
  statusDetail: Record<string, string | undefined>;
  /** filtro de grupo de la lista (se recuerda entre sesiones) */
  grupo: FiltroGrupo;
  setGrupo(g: FiltroGrupo): void;
  /** llave de los chats ocultos (solo en memoria: al recargar la app se vuelven a cerrar); null = cerrados */
  llaveOcultos: string | null;
  setLlaveOcultos(k: string | null): void;
  setAgents(a: AgentTarget[]): void;
  /** trae el uso de todas las cuentas (cada consulta gasta una petición mínima: se reaprovecha 2 min) */
  cargarUso(force?: boolean): Promise<void>;
  setList(items: ChatSummary[], nextCursor: string | null, reset: boolean): void;
  upsertChat(c: ChatSummary): void;
  removeChat(id: string): void;
  setMessages(chatId: string, items: Message[], hasMore: boolean, mode: 'replace' | 'prepend', subViejos?: Part[]): void;
  upsertMessage(chatId: string, m: Message): void;
  setStatus(chatId: string, s: ChatStatus, detail?: string): void;
  setConn(s: ConnState): void;
  apply(e: StreamEvent): void;
}

/** Hora para un mensaje creado en el navegador: nunca anterior a lo que ya hay. El reloj del equipo de Pau puede ir
 *  desfasado respecto al del servidor (el PC iba 40 s atrasado) y, con su hora, un mensaje recién enviado acababa
 *  ordenado ENCIMA de los anteriores. */
function horaCliente(list: Message[]): number {
  const ultimo = list[list.length - 1];
  return Math.max(Date.now(), ultimo ? ultimo.createdAt + 1 : 0);
}

function mergeMessage(list: Message[], m: Message): Message[] {
  // optimista (aún sin eco del servidor): siempre al final, que es lo último que se ha enviado
  if (m.id.startsWith('local-') && !list.some((x) => x.id === m.id)) return list.concat({ ...m, createdAt: horaCliente(list) });
  const i = list.findIndex((x) => x.id === m.id);
  if (i >= 0) { const copy = list.slice(); copy[i] = m; return copy; }
  // optimista: si hay un mensaje local del usuario con el mismo texto, se sustituye
  if (m.role === 'user') {
    const txt = m.parts.map((p) => (p.type === 'text' ? p.text : '')).join('');
    const j = list.findIndex((x) => x.id.startsWith('local-') && x.parts.some((p) => p.type === 'text' && p.text === txt));
    if (j >= 0) { const copy = list.slice(); copy[j] = m; return copy; }
  }
  // reordenar por hora solo entre mensajes con hora del servidor; los locales (hora del navegador, que puede ir
  // desfasada) no se comparan con ellos: se quedan al final hasta que llega su eco
  const esLocal = (x: Message) => x.id.startsWith('local-');
  const servidor = list.filter((x) => !esLocal(x));
  const ultimo = servidor[servidor.length - 1];
  if (ultimo && ultimo.createdAt > m.createdAt) return servidor.concat(m).sort((a, b) => a.createdAt - b.createdAt).concat(list.filter(esLocal));
  return list.concat(m);
}

export const useStore = create<State>((set, get) => ({
  chats: {},
  nextCursor: null,
  listLoaded: false,
  messages: {},
  agents: [],
  uso: {},
  usoAt: 0,
  conn: 'connecting',
  seq: 0,
  statusDetail: {},
  grupo: leerGrupo(),
  llaveOcultos: null,
  setLlaveOcultos: (llaveOcultos) => set({ llaveOcultos }),
  setGrupo: (grupo) => { try { localStorage.setItem(GRUPO_KEY, grupo); } catch { /* */ } set({ grupo }); },
  setAgents: (agents) => set({ agents }),
  cargarUso: async (force = false) => {
    if (!force && Date.now() - get().usoAt < 120_000) return;
    set({ usoAt: Date.now() });
    try {
      const r = await api.usageAll(force);
      set({ uso: Object.fromEntries(r.cuentas.map((u) => [u.account, u])), usoAt: Date.now() });
    } catch { set({ usoAt: 0 }); }
  },
  setList: (items, nextCursor, reset) =>
    set((s) => {
      const chats: Record<string, ChatSummary> = reset ? {} : { ...s.chats };
      if (reset) {
        // conservar los que ya están abiertos o activos aunque no entren en la primera página
        for (const c of Object.values(s.chats)) if (s.messages[c.id] || c.status !== 'idle' || (c.activity && c.activity !== 'none')) chats[c.id] = c;
      }
      for (const c of items) chats[c.id] = c;
      return { chats, nextCursor, listLoaded: true };
    }),
  upsertChat: (c) => set((s) => ({ chats: { ...s.chats, [c.id]: { ...s.chats[c.id], ...c } } })),
  removeChat: (id) => set((s) => { const chats = { ...s.chats }; delete chats[id]; return { chats }; }),
  setMessages: (chatId, items, hasMore, mode, subViejos) =>
    set((s) => {
      const prev = s.messages[chatId];
      let list = items;
      // subagentes de mensajes viejos: al cargar la primera página se reciben; al subir (prepend) se conservan (la lista quita duplicados)
      const viejos = mode === 'replace' ? subViejos : prev?.subViejos;
      if (mode === 'prepend' && prev) {
        const ids = new Set(prev.items.map((m) => m.id));
        list = items.filter((m) => !ids.has(m.id)).concat(prev.items);
      } else if (mode === 'replace' && prev) {
        // conservar mensajes locales pendientes
        const ids = new Set(items.map((m) => m.id));
        const locales = prev.items.filter((m) => m.id.startsWith('local-') && !ids.has(m.id));
        list = items.concat(locales);
      }
      return { messages: { ...s.messages, [chatId]: { items: list, hasMore, loaded: true, ...(viejos?.length && hasMore ? { subViejos: viejos } : {}) } } };
    }),
  upsertMessage: (chatId, m) =>
    set((s) => {
      const prev = s.messages[chatId] ?? { items: [], hasMore: false, loaded: false };
      // mensaje más antiguo que lo cargado (p. ej. la tarjeta de un subagente lanzado hace mucho que avanza o termina):
      // no se cuela arriba de la conversación; solo se actualizan sus tarjetas de subagente en la lista
      const primero = prev.items.find((x) => !x.id.startsWith('local-'));
      if (prev.hasMore && primero && m.createdAt < primero.createdAt && !prev.items.some((x) => x.id === m.id)) {
        const nuevas = m.parts.filter((p) => p.type === 'tool' && /^(Agent|Task)$/.test(p.name));
        if (!nuevas.length) return {};
        const ids = new Set(nuevas.map((p) => (p as Extract<Part, { type: 'tool' }>).toolId));
        const viejos = (prev.subViejos ?? []).filter((p) => !(p.type === 'tool' && ids.has(p.toolId))).concat(nuevas);
        return { messages: { ...s.messages, [chatId]: { ...prev, subViejos: viejos } } };
      }
      return { messages: { ...s.messages, [chatId]: { ...prev, items: mergeMessage(prev.items, m) } } };
    }),
  setStatus: (chatId, status, detail) =>
    set((s) => {
      const c = s.chats[chatId];
      return {
        chats: c ? { ...s.chats, [chatId]: { ...c, status } } : s.chats,
        statusDetail: { ...s.statusDetail, [chatId]: detail },
      };
    }),
  setConn: (conn) => set({ conn }),
  apply: (e) => {
    const st = get();
    if (e.seq) set({ seq: Math.max(st.seq, e.seq) });
    switch (e.type) {
      case 'chat.upsert':
        st.upsertChat(e.chat);
        break;
      case 'message.upsert':
        st.upsertMessage(e.chatId, e.message);
        break;
      case 'chat.status':
        st.setStatus(e.chatId, e.status, e.detail);
        break;
      case 'messages.truncate':
        set((s) => {
          const prev = s.messages[e.chatId];
          if (!prev) return {};
          const i = prev.items.findIndex((m) => m.id === e.fromId);
          if (i < 0) return {};
          return { messages: { ...s.messages, [e.chatId]: { ...prev, items: prev.items.slice(0, i) } } };
        });
        break;
      case 'message.delta': {
        set((s) => {
          const prev = s.messages[e.chatId] ?? { items: [], hasMore: false, loaded: false };
          let items = prev.items;
          let i = items.findIndex((m) => m.id === e.messageId);
          if (i < 0) {
            items = items.concat({ id: e.messageId, role: 'assistant', createdAt: items.length ? items[items.length - 1].createdAt + 1 : Date.now(), parts: [] });
            i = items.length - 1;
          } else items = items.slice();
          const m = items[i];
          const parts: Part[] = m.parts.slice();
          const p = parts[e.partIndex];
          if (!p) {
            while (parts.length < e.partIndex) parts.push({ type: 'text', text: '' });
            parts[e.partIndex] = { type: 'text', text: e.text };
          } else if (p.type === 'text' || p.type === 'thinking') {
            parts[e.partIndex] = { ...p, text: p.text + e.text };
          } else if (p.type === 'tool') {
            parts[e.partIndex] = { ...p, output: (p.output ?? '') + e.text };
          }
          items[i] = { ...m, parts };
          return { messages: { ...s.messages, [e.chatId]: { ...prev, items } } };
        });
        break;
      }
    }
  },
}));

export function sortedChats(chats: Record<string, ChatSummary>): ChatSummary[] {
  return Object.values(chats).sort((a, b) => b.updatedAt - a.updatedAt);
}
