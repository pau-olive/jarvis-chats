import type { ChatStatus, ChatSummary, Message, Part, SearchHit, StreamEvent, SystemInfo } from '../../../shared/types';
import { fragmento, normalizar, palabras } from '../busqueda';
import type { Backend, ConnState, UploadedDoc } from '../api';
import { AGENTS, conversacionGenerica, detalle, generarChats } from './data';

type Ev = StreamEvent extends infer E ? (E extends { seq: number } ? Omit<E, 'seq'> : never) : never;

const espera = (ms: number) => new Promise((r) => setTimeout(r, ms));

const RESPUESTA = `Buena pregunta. Te lo resumo y luego vamos al detalle.

La idea es **no bloquear** el hilo principal: cada petición se lanza como tarea y se recogen todas juntas con \`asyncio.gather\`, limitando la concurrencia con un semáforo para no saturar al proveedor.

\`\`\`python
import asyncio
import httpx

LIMITE = asyncio.Semaphore(8)

async def precio(cliente: httpx.AsyncClient, asin: str) -> float | None:
    async with LIMITE:
        r = await cliente.get(f"https://api.ejemplo.com/precio/{asin}", timeout=10)
        if r.status_code != 200:
            return None
        return r.json()["precio"]

async def main(asins: list[str]) -> dict[str, float | None]:
    async with httpx.AsyncClient() as cliente:
        precios = await asyncio.gather(*(precio(cliente, a) for a in asins))
    return dict(zip(asins, precios))
\`\`\`

Con 8 en paralelo baja de **~4 min a 35 s** para 1.000 productos. Si quieres, lo ajusto según los límites de la API.`;

/** Uso de demo: la primera cuenta sin cupo de 5 h, la segunda holgada (como las cuentas con token), el resto normal. */
function usoDemo(account: string) {
  const i = AGENTS.filter((a) => a.kind === 'claude').findIndex((a) => a.id === `claude:${account}`);
  const semana = { key: 'seven_day', label: 'Semana', utilization: 0.37 + i * 0.12, resetsAt: Date.now() + 4 * 86400_000 };
  if (i === 0) return { account, windows: [{ key: 'five_hour', label: '5 h', utilization: 1, resetsAt: Date.now() + 42 * 60_000, deError: true }, semana], at: Date.now() };
  if (i === 1) return { account, windows: [{ key: 'five_hour', label: '5 h', utilization: 0, resetsAt: 0, sinDato: true }, semana], at: Date.now() };
  return { account, windows: [{ key: 'five_hour', label: '5 h', utilization: 0.46, resetsAt: Date.now() + 2.5 * 3600_000 }, semana], at: Date.now() };
}

export function crearMock(): Backend {
  let avisarSiempre = false;
  let rotacionActiva = true;
  const ahora = Date.now();
  const extra = detalle(ahora);
  const chats = new Map<string, ChatSummary>();
  const archivados = new Map<string, ChatSummary>();
  for (const c of [...extra.chats, ...generarChats(ahora)]) chats.set(c.id, c);
  const mensajes = new Map<string, Message[]>(Object.entries(extra.messages));
  const subs = new Set<(e: StreamEvent) => void>();
  const pendientes = new Map<string, () => void>();
  const cancelados = new Set<string>();
  const cerrados = new Set<string>();
  let seq = 100;
  let n = 0;

  const emit = (e: Ev) => { const ev = { ...e, seq: ++seq } as StreamEvent; subs.forEach((f) => f(ev)); };
  const msgs = (id: string) => {
    if (!mensajes.has(id)) { const c = chats.get(id) ?? archivados.get(id); mensajes.set(id, c ? conversacionGenerica(c) : []); }
    return mensajes.get(id)!;
  };
  const guardar = (chatId: string, m: Message) => {
    const l = msgs(chatId); const i = l.findIndex((x) => x.id === m.id);
    if (i >= 0) l[i] = m; else l.push(m);
    emit({ type: 'message.upsert', chatId, message: structuredClone(m) });
  };
  const estado = (chatId: string, status: ChatStatus, detail?: string) => {
    const c = chats.get(chatId);
    if (c) {
      c.status = status; c.updatedAt = Date.now();
      c.activity = status === 'running' || status === 'waking_model' ? 'working' : status.startsWith('waiting') ? 'waiting' : 'open';
    }
    emit({ type: 'chat.status', chatId, status, detail });
  };
  const tocar = (chatId: string, preview?: string) => {
    const c = chats.get(chatId); if (!c) return;
    c.updatedAt = Date.now(); if (preview) c.preview = preview.slice(0, 120); c.native = false;
    emit({ type: 'chat.upsert', chat: { ...c } });
  };
  /** escribe texto en trozos irregulares, como un modelo real */
  const teclear = async (chatId: string, m: Message, idx: number, texto: string) => {
    let i = 0;
    while (i < texto.length) {
      if (cancelados.has(chatId)) return false;
      const paso = 2 + Math.floor(Math.random() * 9);
      const trozo = texto.slice(i, i + paso); i += paso;
      (m.parts[idx] as { text: string }).text += trozo;
      emit({ type: 'message.delta', chatId, messageId: m.id, partIndex: idx, text: trozo });
      await espera(18 + Math.random() * 40);
    }
    return true;
  };

  async function turno(chatId: string, texto: string) {
    cancelados.delete(chatId);
    const kind = AGENTS.find((a) => a.id === chats.get(chatId)?.agent)?.kind;
    if (kind === 'opencode') { estado(chatId, 'waking_model', 'Despertando la IA del PC…'); await espera(2500); }
    estado(chatId, 'running');
    const m: Message = { id: `m${++n}-${Date.now()}`, role: 'assistant', createdAt: Date.now(), parts: [] };
    await espera(500);
    m.parts.push({ type: 'thinking', text: '' }); guardar(chatId, m);
    if (!(await teclear(chatId, m, 0, 'Pau quiere una solución concreta. Reviso primero el código existente, luego propongo el cambio mínimo y lo explico con un ejemplo corto.'))) return fin(chatId, m);
    const tool: Part = { type: 'tool', toolId: `t${n}`, name: 'Read', title: 'Leyó scraper/precios.py', input: { file_path: '/srv/openprofit/scraper/precios.py' }, status: 'running' };
    m.parts.push(tool); guardar(chatId, m);
    await espera(1200);
    m.parts[1] = { ...tool, status: 'done', output: '1  import requests\n2  \n3  def precio(asin):\n4      r = requests.get(URL.format(asin))\n…  (182 líneas)' };
    guardar(chatId, m);

    if (/permiso/i.test(texto)) {
      m.parts.push({ type: 'permission', requestId: `p${n}`, tool: 'Bash', title: 'Ejecutar `pip install httpx`', detail: 'pip install httpx==0.28.1', status: 'pending' });
      guardar(chatId, m); estado(chatId, 'waiting_permission'); tocar(chatId, 'Necesita permiso para ejecutar pip install httpx');
      const ok = await new Promise<boolean>((res) => pendientes.set(`p${n}`, () => res(true)));
      if (!ok) return;
      estado(chatId, 'running');
    }
    if (/pregunta/i.test(texto)) {
      m.parts.push({ type: 'question', requestId: `q${n}`, status: 'pending', questions: [{ header: 'Enfoque', question: '¿Qué librería prefieres?', options: [{ label: 'httpx', description: 'Moderna, con soporte async nativo.' }, { label: 'aiohttp', description: 'Más veterana y muy rápida.' }] }] });
      guardar(chatId, m); estado(chatId, 'waiting_answer'); tocar(chatId, '¿Qué librería prefieres?');
      await new Promise<void>((res) => pendientes.set(`q${n}`, () => res()));
      estado(chatId, 'running');
    }
    m.parts.push({ type: 'text', text: '' }); guardar(chatId, m);
    if (!(await teclear(chatId, m, m.parts.length - 1, RESPUESTA))) return fin(chatId, m);
    fin(chatId, m);
  }
  function fin(chatId: string, m: Message) {
    if (cancelados.has(chatId)) m.parts.push({ type: 'error', text: 'Interrumpido por ti.' });
    guardar(chatId, m);
    estado(chatId, 'idle');
    const ult = [...m.parts].reverse().find((p) => p.type === 'text') as { text: string } | undefined;
    tocar(chatId, ult?.text.replace(/[`*#>]/g, '').trim());
  }

  // chats ocultos (demo): contraseña en memoria
  let claveOcultos: string | null = null;
  let llaveDemo = '';
  const nuevaLlaveDemo = () => (llaveDemo = `llave-${Date.now()}`);

  const backend: Backend = {
    ocultos: {
      async estado() { return { configurada: !!claveOcultos }; },
      async crear(pw) { await espera(300); if (pw.length < 4) throw new Error('La contraseña debe tener al menos 4 caracteres'); claveOcultos = pw; return { llave: nuevaLlaveDemo() }; },
      async abrir(pw) { await espera(400); if (pw !== claveOcultos) throw new Error('Contraseña incorrecta'); return { llave: nuevaLlaveDemo() }; },
      async cerrar() { llaveDemo = ''; },
      async cambiar(a, n) { await espera(300); if (a !== claveOcultos) throw new Error('Contraseña incorrecta'); claveOcultos = n; llaveDemo = ''; },
    },
    async login(password) { await espera(500); if (!password) throw new Error('Escribe la contraseña'); return 'demo-token'; },
    async agents() { await espera(150); return structuredClone(AGENTS); },
    async chats({ q, cursor, archived, group, ocultos }) {
      await espera(cursor ? 450 : 350);
      if (ocultos && ocultos !== llaveDemo) throw new Error('Los ocultos se han cerrado');
      const fuente = archived ? archivados : chats;
      let l = [...fuente.values()].filter((c) => !!c.hidden === !!ocultos).sort((a, b) => b.updatedAt - a.updatedAt);
      if (group) l = l.filter((c) => c.group === group);
      if (q) { const k = q.toLowerCase(); l = l.filter((c) => c.title.toLowerCase().includes(k)); }
      const desde = cursor ? Number(cursor) : 0;
      const items = l.slice(desde, desde + 40).map((c) => ({ ...c }));
      return { items, nextCursor: desde + 40 < l.length ? String(desde + 40) : null };
    },
    async search(q, limit = 60) {
      const t0 = performance.now();
      await espera(220 + Math.random() * 180);
      const ws = palabras(q);
      if (!ws.length) return { q, items: [], total: 0, tookMs: 0, indexing: false };
      const todos = [...chats.values(), ...archivados.values()].filter((c) => !c.hidden).sort((a, b) => b.updatedAt - a.updatedAt);
      const titulos: SearchHit[] = [];
      const contenido: SearchHit[] = [];
      for (const c of todos) {
        const enTitulo = ws.every((w) => normalizar(c.title).includes(w));
        // como el servidor: todas las palabras en la conversación (aunque sea en mensajes distintos)
        let mejor: { m: Message; sn: string; k: number } | undefined;
        let n = 0;
        const vistas = new Set<string>();
        for (const m of msgs(c.id)) {
          if (m.role === 'system') continue;
          const txt = m.parts.map((p) => (p.type === 'text' ? p.text : '')).join(' ');
          const nt = normalizar(txt);
          const k = ws.filter((w) => nt.includes(w)).length;
          if (!k) continue;
          ws.forEach((w) => { if (nt.includes(w)) vistas.add(w); });
          n++;
          if (!mejor || k > mejor.k) mejor = { m, sn: fragmento(txt, ws) ?? '', k };
        }
        if (vistas.size < ws.length) mejor = undefined;
        const hit: SearchHit = {
          chat: { ...c }, match: enTitulo ? (mejor ? 'both' : 'title') : 'content',
          messageId: mejor?.m.id, role: mejor ? (mejor.m.role === 'user' ? 'user' : 'assistant') : undefined,
          snippet: mejor?.sn, at: mejor?.m.createdAt, count: mejor ? n : undefined,
        };
        if (enTitulo) titulos.push(hit); else if (mejor) contenido.push(hit);
      }
      const items = titulos.concat(contenido);
      return { q, items: items.slice(0, limit), total: items.length, tookMs: Math.round(performance.now() - t0), indexing: false };
    },
    async createChat({ agent, model, text, group }) {
      await espera(300);
      const ag = AGENTS.find((a) => a.id === agent) ?? AGENTS[0];
      const c: ChatSummary = {
        id: `nuevo-${Date.now()}`, agent: ag.id, agentLabel: ag.label, model: model ?? ag.models.find((m) => m.default)?.id,
        title: text ? text.slice(0, 60) : 'Nuevo chat', preview: text, updatedAt: Date.now(), status: 'idle', origin: 'App', native: false,
        group: group ?? 'personal',
      };
      chats.set(c.id, c); mensajes.set(c.id, []);
      emit({ type: 'chat.upsert', chat: { ...c } });
      if (text) void backend.send(c.id, text);
      return { ...c };
    },
    async messages(id, p = {}) {
      await espera(280);
      const l = msgs(id);
      let fin = l.length;
      if (p.before) { const i = l.findIndex((m) => m.id === p.before); if (i >= 0) fin = i; }
      const lim = p.limit ?? 50;
      return { items: structuredClone(l.slice(Math.max(0, fin - lim), fin)), hasMore: fin - lim > 0 };
    },
    async send(id, text, attachments, documents) {
      await espera(120);
      cerrados.delete(id);
      const parts: Part[] = [
        ...(attachments ?? []).map((a) => ({ type: 'image' as const, url: '', name: a.name, mime: a.mime })),
        { type: 'text', text },
        // ---- Adjuntar documento (PDF / texto plano): en el mock solo se guarda el chip, sin mandarlo a ningún modelo ----
        ...(documents ?? []).map((d) => ({ type: 'document' as const, url: d.url, name: d.name, mime: d.mime, size: d.size })),
      ];
      guardar(id, { id: `u${++n}-${Date.now()}`, role: 'user', createdAt: Date.now(), parts });
      tocar(id, text);
      void turno(id, text);
    },
    async uploadImage(_chatId, file) {
      await espera(200);
      return { id: `img${++n}`, name: file.name, mime: file.type, url: '' };
    },
    // ---- Adjuntar documento (PDF / texto plano): stub del mock, no sube nada de verdad ----
    async uploadDoc(_chatId, file): Promise<UploadedDoc> {
      await espera(200);
      return { id: `mock-${Date.now()}`, name: file.name, mime: file.type || 'application/octet-stream', size: file.size, url: '#' };
    },
    async interrupt(id) { cancelados.add(id); },
    async shellOutput(_id, taskId) { await espera(200); return { taskId, text: 'compilando…\nlisto', size: 20, truncated: false, found: true }; },
    async stopShell() { await espera(200); },
    async visto(id) { const c = chats.get(id); if (c?.stop) { c.stop = null; emit({ type: 'chat.upsert', chat: { ...c } }); } },
    async btw(_id, question) { await espera(600); return { response: `(demo) Respuesta aparte a: ${question}` }; },
    async rewind() { await espera(300); return { text: '' }; },
    async permission(id, requestId, decision) {
      for (const m of msgs(id)) m.parts.forEach((p, i) => {
        if (p.type === 'permission' && p.requestId === requestId) { m.parts[i] = { ...p, status: decision === 'deny' ? 'denied' : 'allowed' }; guardar(id, m); }
      });
      const f = pendientes.get(requestId);
      if (f) { pendientes.delete(requestId); f(); }
      else if (decision !== 'deny') { estado(id, 'running'); await espera(900); const l = msgs(id); const m = l[l.length - 1]; m.parts.push({ type: 'tool', toolId: 'tx', name: 'Edit', title: 'Editó api/server.mjs', input: {}, status: 'done', output: 'Añadidas 3 líneas, eliminadas 2' }, { type: 'text', text: 'Hecho. La API arranca ahora aunque Postgres tarde en levantar.' }); guardar(id, m); estado(id, 'idle'); }
      else estado(id, 'idle');
    },
    async answer(id, requestId, answers) {
      for (const m of msgs(id)) m.parts.forEach((p, i) => {
        if (p.type === 'question' && p.requestId === requestId) { m.parts[i] = { ...p, status: 'answered', answers }; guardar(id, m); }
      });
      const f = pendientes.get(requestId);
      if (f) { pendientes.delete(requestId); f(); } else estado(id, 'idle');
    },
    async patch(id, p) {
      const c = chats.get(id) ?? archivados.get(id); if (!c) return;
      if (p.title !== undefined) c.title = p.title;
      if (p.model !== undefined) c.model = p.model;
      if (p.group !== undefined) { c.group = p.group; emit({ type: 'chat.upsert', chat: { ...c } }); }
      if (p.pinned !== undefined) { c.pinned = p.pinned; emit({ type: 'chat.upsert', chat: { ...c } }); }
      if (p.hidden !== undefined) { c.hidden = p.hidden; emit({ type: 'chat.upsert', chat: { ...c } }); }
      if (p.archived === true) { chats.delete(id); archivados.set(id, c); }
      if (p.archived === false) { archivados.delete(id); chats.set(id, c); }
      return { ...c };
    },
    async comandos() {
      return { comandos: [
        { name: 'compact', description: 'Resumir la conversación para liberar contexto', tipo: 'claude' as const, directo: true },
        { name: 'btw', description: 'Pregunta rápida aparte', args: '<pregunta>', tipo: 'jarvis' as const },
        { name: 'model', description: 'Cambiar de modelo o de cuenta', tipo: 'jarvis' as const, directo: true },
      ] };
    },
    async usage(account: string) {
      return usoDemo(account);
    },
    async usageAll() {
      return { cuentas: AGENTS.filter((a) => a.kind === 'claude').map((a) => usoDemo(a.id.split(':')[1] ?? '')) };
    },
    async avisos() { return { avisarSiempre: avisarSiempre }; },
    async setAvisos(p) { avisarSiempre = p.avisarSiempre; return { avisarSiempre }; },
    async rotacion() { return { activa: rotacionActiva }; },
    async setRotacion(p) { rotacionActiva = p.activa; return { activa: rotacionActiva }; },
    async dispositivos() {
      const ahora = Date.now();
      return {
        equipos: [
          { nombre: 'HP (portátil)', tipo: 'pc' as const, estado: 'offline' as const, capacidades: [{ ic: 'pantalla', t: 'Ver la pantalla' }, { ic: 'ventanas', t: 'Abrir programas y ventanas' }, { ic: 'comandos', t: 'Ejecutar comandos' }, { ic: 'navegador', t: 'Manejar el navegador' }, { ic: 'archivos', t: 'Abrir archivos' }] },
          { nombre: 'PC principal (sobremesa de casa)', tipo: 'pc' as const, estado: 'online' as const, capacidades: [{ ic: 'pantalla', t: 'Ver la pantalla' }, { ic: 'ventanas', t: 'Abrir programas y ventanas' }, { ic: 'comandos', t: 'Ejecutar comandos' }, { ic: 'navegador', t: 'Manejar el navegador' }, { ic: 'archivos', t: 'Abrir archivos' }] },
          { nombre: 'Móvil Android', tipo: 'movil' as const, estado: 'online' as const, capacidades: [{ ic: 'tocar', t: 'Ver la pantalla y tocar' }, { ic: 'avisos', t: 'Notificaciones' }, { ic: 'whatsapp', t: 'WhatsApp y mensajes' }, { ic: 'sms', t: 'SMS' }, { ic: 'llamadas', t: 'Llamadas' }, { ic: 'contactos', t: 'Contactos' }, { ic: 'calendario', t: 'Calendario' }, { ic: 'ubicacion', t: 'Ubicación' }, { ic: 'fotos', t: 'Fotos y archivos' }] },
        ],
        sesiones: [
          { id: 's1', nombre: 'Navegador en Windows', ip: '127.0.0.1', ua: '', creada: ahora - 3_600_000, vista: ahora, caduca: ahora + 29 * 86_400_000, caducaMs: 30 * 86_400_000, propia: false, actual: true },
          { id: 's2', nombre: 'App Android (móvil)', ip: '203.0.113.40', ua: '', creada: ahora - 5 * 86_400_000, vista: ahora - 3_600_000, caduca: ahora + 85 * 86_400_000, caducaMs: 90 * 86_400_000, propia: true, actual: false },
        ],
        ajustes: { caducaMs: 30 * 86_400_000, opciones: [86_400_000, 7 * 86_400_000, 30 * 86_400_000, 0] },
        propia: true,
      };
    },
    async revocarSesion() { return { ok: true }; },
    async revocarOtras() { return { cerradas: 0 }; },
    async salir() { return { ok: true }; },
    async setCaducidad(caducaMs) { return { caducaMs, cerradas: 0 }; },
    async setCaducidadSesion() { return { ok: true, cerradas: 0 }; },
    enrolarPcUrl() { return '#'; },
    async enrolarInfo() { return { disponible: true, enlace: 'https://chats.ejemplo/api/vincular?c=demo1234567890abcdef' }; },
    async canjearSesion() { return { token: null }; },
    async system(): Promise<SystemInfo> {
      await espera(150);
      const GB = 1024 ** 3;
      // chats con proceso: los activos + los que se hayan abierto en esta demo, salvo los cerrados
      const vivos = [...chats.values()].filter((c) => !cerrados.has(c.id) && (c.status !== 'idle' || mensajes.has(c.id) || c.origin === 'App')).slice(0, 6);
      const lista = vivos.map((c, i) => ({
        chatId: c.id, title: c.title, agent: c.agent, agentLabel: c.agentLabel, status: c.status,
        busy: c.status !== 'idle' && c.status !== 'error',
        rss: Math.round((c.agentLabel.includes('PC') ? 0.4 : [1.6, 0.9, 0.55, 1.2, 0.35, 0.7][i % 6]) * GB),
        procs: 3 + (i % 4), lastActivity: c.updatedAt,
      })).sort((a, b) => b.rss - a.rss);
      const chatsRss = lista.reduce((s, x) => s + x.rss, 0);
      const total = 31.2 * GB;
      // como el servidor real el 10/11: ~3,9 GB disponibles de 31 y la swap llena (dispara el aviso de RAM baja)
      const available = Math.max(1.2 * GB, 3.9 * GB + Math.sin(Date.now() / 20000) * 0.1 * GB);
      return {
        at: Date.now(), mem: { total, available, used: total - available }, swap: { total: 5 * GB, used: 4.86 * GB },
        load: [3.42, 2.97, 2.61], cpus: 12, chats: lista, chatsRss,
        ai: [
          { id: 'pc', label: 'IA del PC', service: 'active', loaded: false },
          { id: 'asus', label: 'IA del ASUS', service: 'active', loaded: true },
        ],
      };
    },
    async stopChat(id) { await espera(300); cerrados.add(id); },
    async uploadFile(_c: string, f: File) { return { id: 'x.bin', name: f.name, mime: f.type, size: f.size, url: '' }; },
    async prepararVoz() { /* nada */ },
    async transcribir(audio: Blob) { await espera(900); return { text: `Nota de voz de prueba (${Math.round(audio.size / 1024)} KB)`, duration: 3, lang: 'es', model: 'mock', secs: 0.9 }; },
    async deleteChat() { await espera(200); },
    stream(_since, onEvent, onState: (s: ConnState) => void) {
      onState('connecting');
      const t = setTimeout(() => onState('open'), 300);
      subs.add(onEvent);
      return () => { clearTimeout(t); subs.delete(onEvent); };
    },
  };
  return backend;
}
