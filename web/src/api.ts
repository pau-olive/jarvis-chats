import type { AgentTarget, ChatGroup, ChatSummary, Dispositivos, Message, Part, SearchResult, ShellOutput, StreamEvent, SystemInfo } from '../../shared/types';
import { API_BASE, WS_BASE, MOCK, elegirBackend } from './config';
import { crearMock } from './mock/backend';
import { alCambiarActividad, esMovil } from './actividad';

export type Decision = 'allow' | 'allow_always' | 'deny';
export type ConnState = 'connecting' | 'open' | 'closed';

export interface Backend {
  login(password: string): Promise<string>;
  agents(): Promise<AgentTarget[]>;
  /** `ocultos`: la llave de ocultos → solo los chats ocultos */
  chats(p: { q?: string; cursor?: string | null; archived?: boolean; group?: ChatGroup; ocultos?: string }): Promise<{ items: ChatSummary[]; nextCursor: string | null }>;
  /** chats ocultos: ¿hay contraseña?, crearla, abrir (devuelve la llave), cerrar y cambiarla */
  ocultos: {
    estado(): Promise<{ configurada: boolean }>;
    crear(password: string): Promise<{ llave: string }>;
    abrir(password: string): Promise<{ llave: string }>;
    cerrar(llave: string): Promise<void>;
    cambiar(actual: string, nueva: string): Promise<void>;
  };
  createChat(p: { agent: string; model?: string; text?: string; group?: ChatGroup }): Promise<ChatSummary>;
  /** buscador: títulos y contenido de todas las conversaciones */
  search(q: string, limit?: number): Promise<SearchResult>;
  messages(id: string, p?: { before?: string; limit?: number }): Promise<{ items: Message[]; hasMore: boolean; subagentes?: Part[] }>;
  /** attachments: imágenes ya subidas con uploadImage; documents: PDF/texto ya subidos con uploadDoc. Solo agente Claude. */
  send(id: string, text: string, attachments?: Attachment[], documents?: UploadedDoc[], files?: UploadedDoc[]): Promise<void>;
  /** sube CUALQUIER archivo, de cualquier tamaño, en streaming (con progreso 0..1); la IA recibe su ruta en el servidor */
  uploadFile(chatId: string, file: File, onProgress?: (p: number) => void, nombre?: string): Promise<UploadedDoc>;
  /** nota de voz: sube el audio grabado y devuelve lo que se ha dicho (faster-whisper en el servidor).
   *  Con chatId, el audio queda guardado en los adjuntos de ese chat (`audio`). */
  transcribir(audio: Blob, chatId?: string): Promise<Transcripcion>;
  /** al empezar a grabar: el servidor va cargando el modelo de voz mientras se habla */
  prepararVoz(): Promise<void>;
  /** sube una imagen (solo agente Claude); el mensaje se manda luego con `send(..., attachments)` */
  uploadImage(chatId: string, file: File): Promise<Attachment & { url: string }>;
  // ---- Adjuntar documento (PDF / texto plano): solo agente Claude ----
  /** sube un documento (PDF o texto) del chat `id` y devuelve sus metadatos + url de descarga */
  uploadDoc(chatId: string, file: File): Promise<UploadedDoc>;
  interrupt(id: string): Promise<void>;
  /** Pau ha abierto el chat y lo ve: el servidor quita la alerta de parada de la lista */
  visto(id: string): Promise<void>;
  /** /btw: pregunta rápida aparte (no interrumpe ni queda en la conversación) */
  btw(id: string, question: string): Promise<{ response: string }>;
  /** shell en segundo plano del chat: últimas líneas de su salida (las lee el servidor del fichero de Claude Code) */
  shellOutput(id: string, taskId: string, bytes?: number): Promise<ShellOutput>;
  /** para una shell en segundo plano del chat */
  stopShell(id: string, taskId: string): Promise<void>;
  /** editar: vuelve la conversación a justo antes de ese mensaje y devuelve su texto */
  rewind(id: string, messageId: string): Promise<{ text: string }>;
  permission(id: string, requestId: string, decision: Decision): Promise<void>;
  answer(id: string, requestId: string, answers: Record<string, string>): Promise<void>;
  patch(id: string, p: { title?: string; archived?: boolean; model?: string; group?: ChatGroup; agent?: string; pinned?: boolean; hidden?: boolean }): Promise<ChatSummary | void>;
  /** comandos de barra del chat (desplegable al escribir «/»), ya adaptados a Jarvis */
  comandos(chatId: string): Promise<{ comandos: Comando[] }>;
  /** uso (5 h y semana) de una cuenta de Claude: lo que enseña /usage */
  usage(account: string, force?: boolean): Promise<UsageInfo>;
  /** uso de TODAS las cuentas de Claude (indicadores del selector y de Ajustes) */
  usageAll(force?: boolean): Promise<{ cuentas: UsageInfo[] }>;
  /** RAM, swap, carga, procesos de los chats e IAs locales del servidor */
  system(): Promise<SystemInfo>;
  /** «Avisar al móvil aunque esté usando el ordenador» */
  avisos(): Promise<{ avisarSiempre: boolean }>;
  setAvisos(p: { avisarSiempre: boolean }): Promise<{ avisarSiempre: boolean }>;
  /** Ajustes → Uso: rotación automática de cuentas de Claude al quedarse sin cupo */
  rotacion(): Promise<{ activa: boolean }>;
  setRotacion(p: { activa: boolean }): Promise<{ activa: boolean }>;
  /** Ajustes → Dispositivos: equipos que controla la IA, sesiones iniciadas y caducidad */
  dispositivos(): Promise<Dispositivos>;
  revocarSesion(id: string): Promise<{ ok: boolean }>;
  revocarOtras(): Promise<{ cerradas: number }>;
  /** cierra la sesión de ESTE dispositivo en el servidor */
  salir(): Promise<{ ok: boolean }>;
  setCaducidad(caducaMs: number): Promise<{ caducaMs: number; cerradas: number }>;
  /** caducidad de UNA sesión concreta (duración por dispositivo) */
  setCaducidadSesion(id: string, caducaMs: number): Promise<{ ok: boolean; cerradas: number }>;
  /** URL para descargar el paquete que da el control de un PC nuevo a Jarvis (lleva el token para un clic) */
  enrolarPcUrl(): string;
  /** enlace (código no adivinable) para abrir en un PC nuevo y vincularlo, y si hay paquete */
  enrolarInfo(): Promise<{ disponible: boolean; enlace: string }>;
  /** cambia el token maestro compartido por una sesión propia de este dispositivo (null si ya la tiene) */
  canjearSesion(): Promise<{ token: string | null }>;
  /** cierra el proceso de un chat sin borrarlo */
  stopChat(id: string): Promise<void>;
  /** elimina la conversación (la de Claude va a la papelera del servidor) */
  deleteChat(id: string): Promise<void>;
  /** abre el stream; devuelve función para cerrarlo */
  stream(since: number, onEvent: (e: StreamEvent) => void, onState: (s: ConnState) => void): () => void;
}

export interface UsageWindow {
  key: string; label: string; utilization: number; resetsAt: number;
  /** la API no da el número de esta ventana ahora mismo (la cuenta va holgada ahí) */
  sinDato?: boolean;
  /** el 100 % no lo dice la API: lo delató el error de parada de un chat */
  deError?: boolean;
}
export interface UsageInfo { account: string; windows: UsageWindow[]; status?: string; error?: string; fuente?: string; at: number }

export interface Transcripcion { text: string; duration: number; lang: string; model: string; secs: number; audio?: UploadedDoc }

/** comando de barra: jarvis = lo hace la app; claude = de Claude Code; skill = skill o comando de usuario */
export interface Comando { name: string; description: string; args?: string; aliases?: string[]; tipo: 'jarvis' | 'claude' | 'skill'; directo?: boolean }
export interface Attachment { id: string; name: string; mime: string }

// ---- Adjuntar documento (PDF / texto plano): solo agente Claude ----
export interface UploadedDoc { id: string; name: string; mime: string; size: number; url: string }
const DOC_MIME_MAX: Record<string, number> = {
  'application/pdf': 15 * 1024 * 1024,
  'text/plain': 2 * 1024 * 1024,
  'text/markdown': 2 * 1024 * 1024,
  'text/csv': 2 * 1024 * 1024,
};
function extraerBase64(dataUrl: string): string {
  const i = dataUrl.indexOf(',');
  return i >= 0 ? dataUrl.slice(i + 1) : dataUrl;
}
function leerArchivo(file: File, comoTexto: boolean): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result ?? ''));
    r.onerror = () => reject(new Error('No se pudo leer el fichero'));
    if (comoTexto) r.readAsText(file); else r.readAsDataURL(file);
  });
}

const TOKEN_KEY = 'jc.token';
export const auth = {
  get: (): string | null => {
    try { return localStorage.getItem(TOKEN_KEY); } catch { return null; }
  },
  set: (t: string) => { try { localStorage.setItem(TOKEN_KEY, t); } catch { /* sin almacenamiento */ } },
  clear: () => { try { localStorage.removeItem(TOKEN_KEY); } catch { /* */ } },
};

export class ApiError extends Error {
  constructor(public status: number, msg: string) { super(msg); }
}

let onUnauthorized: () => void = () => {};
export function setOnUnauthorized(fn: () => void) { onUnauthorized = fn; }

async function req<T>(method: string, path: string, body?: unknown): Promise<T> {
  const headers: Record<string, string> = {};
  const t = auth.get();
  if (t) headers.Authorization = `Bearer ${t}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  let res: Response;
  try {
    res = await fetch(API_BASE + path, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined });
  } catch {
    throw new ApiError(0, 'No hay conexión con el servidor');
  }
  if (res.status === 401 && path !== '/api/login') {
    onUnauthorized();
    throw new ApiError(401, 'Sesión caducada');
  }
  if (!res.ok) {
    let msg = `Error ${res.status}`;
    try { const j = await res.json(); if (j?.error) msg = String(j.error); } catch { /* */ }
    throw new ApiError(res.status, msg);
  }
  if (res.status === 204 || res.status === 202) return undefined as T;
  const txt = await res.text();
  return (txt ? JSON.parse(txt) : undefined) as T;
}

const enc = encodeURIComponent;

const real: Backend = {
  async login(password) {
    const r = await req<{ token: string }>('POST', '/api/login', { password });
    return r.token;
  },
  agents: () => req('GET', '/api/agents'),
  chats: ({ q, cursor, archived, group, ocultos }) => {
    const s = new URLSearchParams();
    if (ocultos) { s.set('ocultos', '1'); s.set('llave', ocultos); }
    if (q) s.set('q', q);
    if (cursor) s.set('cursor', cursor);
    s.set('archived', archived ? '1' : '0');
    if (group) s.set('group', group);
    return req('GET', `/api/chats?${s}`);
  },
  createChat: (p) => req('POST', '/api/chats', p),
  ocultos: {
    estado: () => req('GET', '/api/ocultos'),
    crear: (password) => req('POST', '/api/ocultos/crear', { password }),
    abrir: (password) => req('POST', '/api/ocultos/abrir', { password }),
    cerrar: async (llave) => { await req('POST', '/api/ocultos/cerrar', { llave }); },
    cambiar: async (actual, nueva) => { await req('POST', '/api/ocultos/cambiar', { actual, nueva }); },
  },
  search: (q, limit = 60) => req('GET', `/api/search?q=${enc(q)}&limit=${limit}`),
  messages: (id, p = {}) => {
    const s = new URLSearchParams();
    if (p.before) s.set('before', p.before);
    s.set('limit', String(p.limit ?? 50));
    return req('GET', `/api/chats/${enc(id)}/messages?${s}`);
  },
  send: (id, text, attachments, documents, files) => req('POST', `/api/chats/${enc(id)}/messages`,
    { text, ...(attachments?.length ? { attachments } : {}), ...(documents?.length ? { documents } : {}), ...(files?.length ? { files } : {}) }),
  async uploadFile(chatId, file, onProgress, nombre) {
    const subir = (cuerpo: Blob) => new Promise<UploadedDoc>((resolve, reject) => {
      const x = new XMLHttpRequest();
      x.open('POST', `${API_BASE}/api/chats/${enc(chatId)}/upload-file?name=${encodeURIComponent(nombre || file.name)}`);
      x.setRequestHeader('Authorization', `Bearer ${auth.get() ?? ''}`);
      x.setRequestHeader('X-File-Mime', file.type || 'application/octet-stream');
      x.upload.onprogress = (e) => { if (e.lengthComputable) onProgress?.(e.loaded / e.total); };
      x.onload = () => {
        let j: { error?: string } = {};
        try { j = JSON.parse(x.responseText || '{}'); } catch { /* sin cuerpo */ }
        if (x.status === 200) resolve(j as unknown as UploadedDoc); else reject(new ApiError(x.status, j.error || `Error ${x.status} al subir`));
      };
      x.onerror = () => reject(new ApiError(0, 'Sin conexión al subir el archivo'));
      x.onabort = () => reject(new ApiError(0, 'Subida cancelada'));
      x.send(cuerpo);
    });
    try {
      return await subir(file);
    } catch (e) {
      // Android WebView: con PDFs grandes elegidos del selector (content://), Chromium aborta el envío del File
      // sin llegar al servidor (ERR_UPLOAD_FILE_CHANGED/ERR_ACCESS_DENIED: solo pasa el OPTIONS). Reintento con
      // una copia en memoria, leída por trozos (FileReader sí puede leerlo). 15/11/2026
      if (!(e instanceof ApiError) || e.status !== 0 || e.message === 'Subida cancelada') throw e;
      let copia: Blob;
      try {
        const trozos: ArrayBuffer[] = [];
        for (let i = 0; i < file.size; i += 8 * 1024 * 1024) trozos.push(await file.slice(i, i + 8 * 1024 * 1024).arrayBuffer());
        copia = new Blob(trozos, { type: file.type || 'application/octet-stream' });
      } catch {
        throw new ApiError(0, 'No se pudo leer el archivo en el móvil');
      }
      onProgress?.(0);
      return subir(copia);
    }
  },
  async transcribir(audio, chatId) {
    const t = auth.get();
    let res: Response;
    try {
      res = await fetch(`${API_BASE}/api/transcribir?lang=es${chatId ? `&chat=${enc(chatId)}` : ''}`, {
        method: 'POST',
        headers: { ...(t ? { Authorization: `Bearer ${t}` } : {}), 'Content-Type': audio.type || 'audio/webm' },
        body: audio,
      });
    } catch {
      throw new ApiError(0, 'No hay conexión con el servidor: no se pudo enviar el audio');
    }
    if (res.status === 401) { onUnauthorized(); throw new ApiError(401, 'Sesión caducada'); }
    let j: Transcripcion & { error?: string };
    try { j = await res.json(); } catch { throw new ApiError(res.status, `Error ${res.status} al transcribir`); }
    if (!res.ok) throw new ApiError(res.status, j.error || `Error ${res.status} al transcribir`);
    return j;
  },
  prepararVoz: () => req('POST', '/api/transcribir/preparar', {}),
  async uploadImage(chatId, file) {
    const dataBase64 = extraerBase64(await leerArchivo(file, false));
    return req('POST', `/api/chats/${enc(chatId)}/upload`, { name: file.name, mime: file.type, dataBase64 });
  },
  // ---- Adjuntar documento (PDF / texto plano): solo agente Claude ----
  async uploadDoc(chatId, file) {
    const mime = file.type || 'application/octet-stream';
    if (!(mime in DOC_MIME_MAX)) throw new ApiError(400, `Tipo de documento no admitido: ${mime || 'desconocido'}`);
    if (file.size > DOC_MIME_MAX[mime]) throw new ApiError(413, 'Documento demasiado grande');
    const esTexto = mime.startsWith('text/');
    const body: Record<string, unknown> = { name: file.name, mime };
    if (esTexto) body.text = await leerArchivo(file, true);
    else body.dataBase64 = extraerBase64(await leerArchivo(file, false));
    return req<UploadedDoc>('POST', `/api/chats/${enc(chatId)}/upload-doc`, body);
  },
  interrupt: (id) => req('POST', `/api/chats/${enc(id)}/interrupt`, {}),
  visto: (id) => req('POST', `/api/chats/${enc(id)}/visto`, {}),
  btw: (id, question) => req('POST', `/api/chats/${enc(id)}/btw`, { question }),
  shellOutput: (id, taskId, bytes) => req('GET', `/api/chats/${enc(id)}/shells/${enc(taskId)}${bytes ? `?bytes=${bytes}` : ''}`),
  stopShell: (id, taskId) => req('POST', `/api/chats/${enc(id)}/shells/${enc(taskId)}/stop`, {}),
  rewind: (id, messageId) => req('POST', `/api/chats/${enc(id)}/rewind`, { messageId }),
  permission: (id, requestId, decision) => req('POST', `/api/chats/${enc(id)}/permission`, { requestId, decision }),
  answer: (id, requestId, answers) => req('POST', `/api/chats/${enc(id)}/answer`, { requestId, answers }),
  patch: (id, p) => req('PATCH', `/api/chats/${enc(id)}`, p),
  comandos: (chatId) => req('GET', `/api/comandos?chat=${enc(chatId)}`),
  usage: (account, force) => req('GET', `/api/usage?account=${enc(account)}${force ? '&force=1' : ''}`),
  usageAll: (force) => req('GET', `/api/usage/all${force ? '?force=1' : ''}`),
  system: () => req('GET', '/api/system'),
  avisos: () => req('GET', '/api/avisos'),
  setAvisos: (p) => req('PUT', '/api/avisos', p),
  rotacion: () => req('GET', '/api/rotacion'),
  setRotacion: (p) => req('PUT', '/api/rotacion', p),
  dispositivos: () => req('GET', '/api/dispositivos'),
  revocarSesion: (id) => req('POST', '/api/sesiones/revocar', { id }),
  revocarOtras: () => req('POST', '/api/sesiones/revocar-otras', {}),
  salir: () => req('POST', '/api/sesiones/salir', {}),
  setCaducidad: (caducaMs) => req('PUT', '/api/sesiones/ajustes', { caducaMs }),
  setCaducidadSesion: (id, caducaMs) => req('POST', '/api/sesiones/caducidad', { id, caducaMs }),
  enrolarPcUrl: () => `${API_BASE}/api/enrolar-pc?token=${encodeURIComponent(auth.get() ?? '')}`,
  enrolarInfo: () => req('GET', '/api/enrolar-info'),
  canjearSesion: () => req('POST', '/api/sesiones/canjear', {}),
  stopChat: (id) => req('POST', `/api/chats/${enc(id)}/stop`, {}),
  deleteChat: (id) => req('DELETE', `/api/chats/${enc(id)}`),
  stream(since, onEvent, onState) {
    let ws: WebSocket | null = null;
    let cerrado = false;
    let intento = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let ultimo = since;
    const abrir = () => {
      if (cerrado) return;
      onState('connecting');
      const url = `${WS_BASE}/api/stream?token=${enc(auth.get() ?? '')}${ultimo ? `&since=${ultimo}` : ''}`;
      try { ws = new WebSocket(url); } catch { programar(); return; }
      ws.onopen = () => { intento = 0; onState('open'); avisarActividad(); };
      ws.onmessage = (m) => {
        try {
          const ev = JSON.parse(String(m.data)) as StreamEvent;
          if (typeof ev.seq === 'number') ultimo = Math.max(ultimo, ev.seq);
          onEvent(ev);
        } catch { /* línea rara: se ignora */ }
      };
      ws.onclose = (e) => {
        ws = null;
        if (cerrado) return;
        if (e.code === 4401 || e.code === 1008) { onUnauthorized(); return; }
        onState('closed');
        programar();
      };
      ws.onerror = () => { try { ws?.close(); } catch { /* */ } };
    };
    const programar = () => {
      clearTimeout(timer);
      const espera = Math.min(15000, 600 * 2 ** intento) + Math.random() * 400;
      intento++;
      // cada 2 fallos seguidos, volver a elegir servidor (p. ej. al entrar en una red que bloquea el dominio principal)
      timer = setTimeout(intento % 2 === 0 ? () => { void elegirBackend().then(abrir); } : abrir, espera);
    };
    const reanudar = () => {
      if (document.visibilityState !== 'visible' || cerrado) return;
      // al volver de segundo plano: si el socket murió, reconectar ya
      if (!ws || ws.readyState > 1) { clearTimeout(timer); intento = 0; void elegirBackend().then(abrir); }
    };
    const online = () => { if (!ws) { clearTimeout(timer); intento = 0; void elegirBackend().then(abrir); } };
    // en un ordenador: decir al servidor si Pau lo está usando (al cambiar y con latido mientras sí),
    // para que el aviso de «tarea terminada» no le suene en el móvil (actividad.ts / server/src/escritorio.ts)
    let activo = false;
    const avisarActividad = () => { if (!esMovil() && ws?.readyState === 1) try { ws.send(JSON.stringify({ type: 'actividad', activo })); } catch { /* */ } };
    const dejarActividad = esMovil() ? () => {} : alCambiarActividad((a) => { activo = a; avisarActividad(); });
    const latido = setInterval(() => { if (activo) avisarActividad(); }, 30_000);
    document.addEventListener('visibilitychange', reanudar);
    window.addEventListener('online', online);
    abrir();
    return () => {
      cerrado = true;
      clearTimeout(timer);
      clearInterval(latido);
      dejarActividad();
      document.removeEventListener('visibilitychange', reanudar);
      window.removeEventListener('online', online);
      try { ws?.close(); } catch { /* */ }
    };
  },
};

export const api: Backend = MOCK ? crearMock() : real;
