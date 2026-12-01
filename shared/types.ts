// Tipos compartidos backend <-> app. Fuente de verdad: SPEC.md. No cambiar sin actualizar SPEC.md.

export type AgentKind = 'claude' | 'codex' | 'opencode' | 'jarvis';

export type ChatStatus =
  | 'idle'
  | 'running'
  | 'waiting_permission'
  | 'waiting_answer'
  | 'waking_model'
  | 'error';

/** Grupo de la conversación en la lista: lo elige Pau; por defecto, según el cwd/proyecto (JC_GRUPO_TRABAJO → trabajo). */
export type ChatGroup = 'personal' | 'trabajo';
/**
 * Si la conversación se está usando ahora (para la lista):
 * - working: el agente está ejecutando (status running / waking_model)
 * - waiting: espera a Pau (status waiting_permission / waiting_answer)
 * - open: tiene proceso vivo en el servidor (tmux jc-*) pero está ociosa
 * - elsewhere: conversación nativa de Claude que se usa ahora mismo FUERA de la app
 *   (proceso `claude` vivo en el servidor con ese session id, o su .jsonl modificado hace < 3 min, p. ej. por conv-sync)
 * - none: nada
 * Prioridad: working > waiting > elsewhere > open > none.
 */
export type ChatActivity = 'working' | 'waiting' | 'open' | 'elsewhere' | 'none';

export interface ModelOption { id: string; label: string; default?: boolean }

/** Un destino elegible en el selector: p. ej. 'claude:principal', 'codex', 'opencode', 'jarvis'. */
export interface AgentTarget { id: string; kind: AgentKind; label: string; models: ModelOption[] }

export interface ChatSummary {
  id: string;
  agent: string;        // id de AgentTarget
  agentLabel: string;
  model?: string;
  title: string;
  preview?: string;
  updatedAt: number;    // ms
  status: ChatStatus;
  origin: string;       // dispositivo donde se usó por última vez: 'Portátil' | 'PC principal' | 'Servidor' | 'App' | 'Sincronizada' (sin dato)
  bytes?: number;       // peso de la conversación (fichero de Claude), si se conoce
  native: boolean;      // true si viene del historial nativo (Claude/Codex) y no se ha abierto aún desde la app
  archived?: boolean;   // true si está archivado (no debe salir en la lista principal)
  pinned?: boolean;     // fijado: su proceso no se cierra por inactividad (sale primero en la lista)
  hidden?: boolean;     // oculto: no sale en la lista ni en el buscador; se ve con la contraseña de ocultos
  group: ChatGroup;     // 'personal' | 'trabajo' (elegido a mano o, si no, por el cwd/proyecto)
  activity?: ChatActivity; // ver ChatActivity; el backend lo manda siempre (también 'none'); ausente = 'none'
  activityHint?: string;   // solo con 'elsewhere': de dónde se deduce («Proceso de Claude en el servidor», «Modificada hace 1 min»)
  /** se paró sin terminar bien (él o un subagente/shell suyo): alerta de la lista. El backend lo manda siempre (null = nada que avisar) */
  stop?: ChatStop | null;
}

/**
 * Motivo de parada de un chat, para la alerta de la lista (server/src/paradas.ts lo deduce del error).
 * Se borra cuando Pau escribe en el chat o lo abre y lo ve (POST /api/chats/:id/visto).
 * 'permission' no se guarda: sale mientras el chat espera un permiso.
 */
export interface ChatStop {
  kind: 'limit' | 'api' | 'offline' | 'crash' | 'restart' | 'permission' | 'error';
  /** corto y legible: «Límite de 5 h de la cuenta info · vuelve 14:10», «Subagente parado: error de la API» */
  text: string;
  /** ms: cuándo se puede reanudar (límites), si se sabe */
  until?: number;
  /** lo paró un subagente o un shell en segundo plano, no el propio chat */
  sub?: boolean;
  /** texto completo del error (para el title/tooltip) */
  detail?: string;
  at: number;
}

/** Resultado del buscador (GET /api/search). */
export interface SearchHit {
  chat: ChatSummary;
  match: 'title' | 'content' | 'both'; // dónde coincide: título, contenido o ambos
  messageId?: string;   // mensaje donde aparece (para saltar a él al abrir)
  role?: 'user' | 'assistant';
  snippet?: string;     // fragmento; cada coincidencia va entre \u0002 y \u0003
  at?: number;          // fecha del mensaje (ms)
  count?: number;       // nº de bloques de texto con coincidencia en esa conversación
}

export interface SearchResult { q: string; items: SearchHit[]; total: number; tookMs: number; indexing: boolean }

export interface Question {
  question: string;
  header?: string;
  multiSelect?: boolean;
  options: { label: string; description?: string }[];
}

export type Part =
  | { type: 'text'; text: string }
  | { type: 'thinking'; text: string }
  | { type: 'image'; url: string; name: string; mime: string }
  /** agentId: id del subagente de Claude (Agent/Task) para escribirle con SendMessage */
  | { type: 'tool'; toolId: string; name: string; title: string; input: unknown; output?: string; status: 'running' | 'done' | 'error'; steps?: SubStep[]; shell?: BgShell; agentId?: string }
  | { type: 'permission'; requestId: string; tool: string; title: string; detail?: string; diff?: string; status: 'pending' | 'allowed' | 'denied' }
  | { type: 'question'; requestId: string; questions: Question[]; status: 'pending' | 'answered'; answers?: Record<string, string> }
  | { type: 'error'; text: string }
  // ---- Adjuntar documento (PDF / texto plano) a un mensaje: solo agente Claude ----
  | { type: 'document'; url: string; name: string; mime: string; size: number };

/**
 * Shell en segundo plano (Claude Code: Bash con run_in_background, comando pasado a segundo plano por tiempo, o Monitor).
 * Va en la parte `tool` que la lanzó; mientras `state==='running'` la parte sigue con status 'running'.
 * La salida no viaja en el mensaje: se pide con GET /api/chats/:id/shells/:taskId (últimos KB del fichero de salida).
 */
export interface BgShell {
  taskId: string;
  kind: 'shell' | 'monitor';
  state: 'running' | 'completed' | 'failed' | 'stopped';
  startedAt: number;     // ms
  endedAt?: number;      // ms
  exitCode?: number;
  summary?: string;      // aviso de fin de Claude Code («… failed with exit code 3»)
}

/** GET /api/chats/:id/shells/:taskId */
export interface ShellOutput { taskId: string; text: string; size: number; truncated: boolean; mtime?: number; found: boolean }

/** Paso de un subagente (lo que hace por dentro), para verlo en su tarjeta */
/** kind 'msg': mensaje que le llega al subagente con SendMessage (from: 'pau' si lo escribió Pau desde la app, 'claude' si fue el agente principal) */
export interface SubStep { id?: string; kind: 'tool' | 'text' | 'msg'; title: string; status?: 'running' | 'done' | 'error'; from?: 'pau' | 'claude' }

/** queued: mensaje del usuario enviado con Claude trabajando; aún no lo ha leído (se le entrega en cuanto puede, como en Claude Code). */
/** Velocidad de una respuesta de la IA: tokens de salida (incluido lo que piensa) entre el tiempo generando.
 *  `estimado`: los tokens salen de contar caracteres (el agente no dio la cifra real). */
export interface MsgMetrics { outTokens: number; genSeconds: number; tokPerSec: number; totalSeconds?: number; estimado?: boolean }

export interface Message { id: string; role: 'user' | 'assistant' | 'system'; createdAt: number; parts: Part[]; queued?: boolean; metrics?: MsgMetrics }

export type StreamEvent =
  | { seq: number; type: 'chat.upsert'; chat: ChatSummary }
  | { seq: number; type: 'message.upsert'; chatId: string; message: Message }
  | { seq: number; type: 'message.delta'; chatId: string; messageId: string; partIndex: number; text: string }
  | { seq: number; type: 'chat.status'; chatId: string; status: ChatStatus; detail?: string }
  | { seq: number; type: 'chat.delete'; chatId: string }
  /** se ha vuelto a un mensaje anterior (editar): fuera ese mensaje y todo lo posterior */
  | { seq: number; type: 'messages.truncate'; chatId: string; fromId: string };

/** Un chat de la app con proceso vivo (sesión tmux jc-<id>) y lo que ocupa. */
export interface SystemProc {
  chatId: string;
  title: string;
  agent: string;          // id de AgentTarget ('' si la tmux no tiene chat registrado)
  agentLabel: string;
  status: ChatStatus;
  busy: boolean;          // turno en curso: no se puede cerrar
  rss: number;            // bytes, suma del árbol de procesos de la tmux
  procs: number;          // nº de procesos del árbol
  lastActivity?: number;  // ms
}

export interface LocalAi {
  id: 'pc' | 'asus' | 'ink' | 'mac' | 'macqwen';
  label: string;          // «IA del PC», «IA del ASUS»
  service: 'active' | 'inactive' | 'failed' | 'unknown'; // servicio ia-timbre@<id>
  loaded: boolean;        // el modelo responde en /health (sin despertarlo)
}

/** GET /api/system. Todos los tamaños en bytes. */
export interface SystemInfo {
  at: number;
  mem: { total: number; available: number; used: number };   // used = total - MemAvailable
  swap: { total: number; used: number };
  load: [number, number, number];
  cpus: number;
  chats: SystemProc[];
  chatsRss: number;
  ai: LocalAi[];
}

// ---- Solo backend ----

export interface ChatRecord {
  id: string;
  agent: string;              // id de AgentTarget
  kind: AgentKind;
  account?: string;           // cuenta de Claude (nombre de carpeta) si kind==='claude'
  model?: string;
  nativeId?: string;          // session_id de Claude, thread id de Codex, sessionId ACP
  title: string;
  cwd: string;
  createdAt: number;
  updatedAt: number;
  status: ChatStatus;
  archived: boolean;
  origin: string;
  /** grupo elegido a mano (gana siempre); si falta, se deduce del cwd */
  group?: ChatGroup;
  /** fijado: el barrido de inactividad no lo cierra nunca */
  pinned?: boolean;
  /** oculto: fuera de la lista y del buscador; solo con la contraseña de ocultos (server/src/ocultos.ts) */
  hidden?: boolean;
  /** conversación sincronizada cuyo cwd original (p. ej. /root/... de un portátil) no existe en ESTA máquina:
   *  se retoma en `cwd` (el hogar de esta cuenta) pero sin los archivos ni procesos de aquel.
   *  El adaptador debe avisar de esto en vez de seguir como si tuviera acceso. */
  cwdAway?: string;
}

export type ChatEvent =
  | { type: 'message.upsert'; message: Message }
  | { type: 'message.delta'; messageId: string; partIndex: number; text: string }
  | { type: 'title'; title: string }
  /** Claude ya ha leído un mensaje que estaba en cola */
  | { type: 'user.delivered'; messageId: string }
  /** un subagente o un shell en segundo plano se ha parado sin terminar bien: `text` es su error (paradas.ts lo resume) */
  | { type: 'stop'; text: string; quien: 'subagente' | 'shell' };

export interface AdapterCtx {
  chatId: string;
  chat: ChatRecord;
  /** escribe una línea (sin \n final) en el stdin del CLI del chat */
  write(line: string): void;
  emit(ev: ChatEvent): void;
  setNativeId(id: string): void;
  setStatus(s: ChatStatus, detail?: string): void;
  /** estado libre del adaptador para este chat (persistido en memoria mientras vive el backend) */
  state: Record<string, unknown>;
}

export interface LaunchSpec { cmd: string; args: string[]; env: Record<string, string>; cwd: string }

/**
 * Documento adjunto (PDF o texto plano) ya leído de disco, listo para mandar al CLI.
 * - PDF: dataBase64OrText = contenido en base64 (va como content-block `document` con source base64).
 * - texto (.txt/.md/.csv…): dataBase64OrText = contenido ya decodificado a utf8 (se mete como texto normal).
 * Solo lo usa el adaptador de Claude (adapters/claude.ts); el resto de adaptadores lo ignoran.
 */
export interface DocumentAttachment { mime: string; name: string; dataBase64OrText: string }

export interface AgentAdapter {
  kind: AgentKind;
  listTargets(): Promise<AgentTarget[]>;
  command(chat: ChatRecord): LaunchSpec;
  /** se llama una vez al arrancar el proceso (p. ej. handshake initialize/session/new de ACP o app-server) */
  onStart?(ctx: AdapterCtx): void;
  onOutput(line: string, ctx: AdapterCtx): void;
  /** images/documents: adjuntos, solo soportados por el adaptador de Claude; uuid: id del mensaje (el agente lo conserva en su historial) */
  sendUserMessage(text: string, ctx: AdapterCtx, images?: { mime: string; dataBase64: string }[], documents?: DocumentAttachment[], uuid?: string): void;
  /** nº de subagentes/tareas en segundo plano todavía vivos (el proceso no se cierra por inactividad mientras haya) */
  background?(ctx: AdapterCtx): number;
  /** para una tarea en segundo plano (shell/monitor) por su id; solo Claude */
  stopTask?(taskId: string, ctx: AdapterCtx): Promise<void>;
  /** /btw: pregunta aparte con el contexto de la conversación, sin interrumpir ni quedar en el historial */
  sideQuestion?(question: string, history: { question: string; response: string }[], ctx: AdapterCtx): Promise<string>;
  /** vuelve la conversación a justo antes del mensaje `uuid` (lo quita a él y todo lo posterior); devuelve su texto */
  rewind?(uuid: string, ctx: AdapterCtx): Promise<{ prefillText?: string; fromMessageId?: string }>;
  respondPermission(requestId: string, decision: 'allow' | 'allow_always' | 'deny', ctx: AdapterCtx): void;
  respondQuestion(requestId: string, answers: Record<string, string>, ctx: AdapterCtx): void;
  interrupt(ctx: AdapterCtx): void;
  /** reconstruye mensajes desde los ficheros nativos (historial) */
  loadHistory?(chat: ChatRecord): Promise<Message[]>;
}

// ---- Dispositivos (Ajustes): equipos que controla la IA + sesiones de login ----
/** Una cosa concreta que Jarvis puede hacer en un equipo (se despliega bajo cada equipo). */
export interface Capacidad {
  ic: string;
  t: string;
  d?: string;
}
export interface EquipoControlado {
  nombre: string;
  /** 'pc' sobremesa/portátil Windows, 'movil' el Android */
  tipo: 'pc' | 'movil';
  estado: 'online' | 'offline' | 'desconocido';
  detalle?: string;
  /** lo que Jarvis puede hacer en este equipo (se enseña al desplegarlo) */
  capacidades: Capacidad[];
}
/** Una sesión de inicio de sesión en un dispositivo (navegador/app). `actual` = este mismo dispositivo. */
export interface SesionVista {
  id: string;
  nombre: string;
  ip: string;
  ua: string;
  creada: number;
  vista: number;
  /** cuándo caduca (ms); 0 = nunca */
  caduca: number;
  /** duración efectiva de esta sesión (ms); 0 = nunca */
  caducaMs: number;
  /** tiene una duración propia distinta de la global */
  propia: boolean;
  actual: boolean;
}
export interface AjustesSesiones { caducaMs: number; opciones: number[] }
export interface Dispositivos {
  equipos: EquipoControlado[];
  sesiones: SesionVista[];
  ajustes: AjustesSesiones;
  /** este dispositivo ya usa una sesión propia (no el token maestro) */
  propia: boolean;
}
