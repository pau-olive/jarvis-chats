import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { Message, Part } from '../../../shared/types';
import { api, type Attachment, type Comando, type UploadedDoc } from '../api';
import { useStore } from '../store';
import { toast } from '../toast';
import { avisarSiRamBaja } from '../system';
import { actividad, enDispositivo, kindOf, modelLabel, nombreIA, partesEtiqueta, peso } from '../util';
import { AgentPicker, EtiquetaSelector } from './AgentPicker';
import { UsoSheet } from './Uso';
import { Shells, ShellsPill, VER_SHELL } from './Shells';
import { ABRIR_SUBAGENTE, Subagentes, subagentesDe } from './Subagentes';
import { mensajeASubagente } from '../../../shared/subagentes';
import { IcTrash } from './Icons';
import { IcMeter, IcMostrar, IcOcultar } from './Icons';
import { ClaveOcultos } from './Ocultos';
import { Composer, historialDeUsuario, type ComposerHandle } from './Composer';
import { useSoltarArchivos } from './SoltarArchivos';
import { Markdown } from './Markdown';
import { AgentIcon, IcBack, IcChevronDown, IcDevices, IcDown, IcMore, IcPencil, IcPin, IcPinOff, IcX, Mark, OriginIcon } from './Icons';
import { MessageView } from './MessageView';
import { ListaDocs, PanelDoc, documentosDe } from './PanelDoc';
import { EV_PANEL, abrirDoc, type DocAbrir } from './visorApi';
import { IcFile } from './Icons';
import { ErrorPart } from './Parts';
import { Sheet } from './Sheet';
import { IcoGrupo, NOMBRE_GRUPO, otroGrupo } from './Grupo';
import { useSaltoBusqueda } from './useSaltoBusqueda';

const VACIO: Message[] = [];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** lo mismo que deja hacer la terminal de cada agente */
const PUEDE_BTW = new Set(['claude', 'codex', 'opencode']);
const editable = (kind: string, id: string) => (kind === 'claude' && UUID.test(id)) || (kind === 'codex' && (UUID.test(id) || id.startsWith('cx-')));
interface Btw { q: string; r?: string; err?: string }

function EsqueletoChat() {
  return (
    <div className="chat-skel" aria-hidden>
      <div className="skel skel-bubble" />
      <div className="skel" style={{ width: '92%' }} />
      <div className="skel" style={{ width: '84%' }} />
      <div className="skel" style={{ width: '60%' }} />
      <div className="skel skel-bubble" style={{ width: '40%' }} />
      <div className="skel" style={{ width: '88%' }} />
      <div className="skel" style={{ width: '72%' }} />
    </div>
  );
}

export function ChatView({ chatId, movil, onBack }: { chatId: string; movil: boolean; onBack: () => void }) {
  const chat = useStore((s) => s.chats[chatId]);
  const ms = useStore((s) => s.messages[chatId]);
  const agents = useStore((s) => s.agents);
  const detail = useStore((s) => s.statusDetail[chatId]);
  const items = ms?.items ?? VACIO;
  // lo que Pau ha escrito en este chat (↑/↓ en el cuadro, como en la terminal de Claude Code)
  const historial = useMemo(() => historialDeUsuario(items), [items]);
  const [picker, setPicker] = useState(false);
  const [uso, setUso] = useState(false);
  // comandos de barra de este chat (desplegable al escribir «/»): los de Jarvis + los de Claude Code y skills de su cuenta
  const [comandos, setComandos] = useState<Comando[]>([]);
  useEffect(() => {
    let vivo = true;
    api.comandos(chatId).then((r) => { if (vivo) setComandos(r.comandos); }, () => { /* sin desplegable: se puede escribir igual */ });
    return () => { vivo = false; };
  }, [chatId, chat?.agent]);
  const [enviando, setEnviando] = useState(false);
  const [menu, setMenu] = useState(false);
  const [renombrar, setRenombrar] = useState(false);
  const [titulo, setTitulo] = useState('');
  const [abajo, setAbajo] = useState(true);
  const [errorCarga, setErrorCarga] = useState('');
  const [btw, setBtw] = useState<Btw | null>(null);
  const composer = useRef<ComposerHandle>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const contenido = useRef<HTMLDivElement>(null);
  const pegado = useRef(true);
  const cargandoViejos = useRef(false);

  const kind = kindOf(chat?.agent, agents);
  const status = chat?.status ?? 'idle';
  const activo = status === 'running' || status === 'waking_model';
  const ocupado = activo || status === 'waiting_permission' || status === 'waiting_answer';
  const fuera = !!chat && actividad(chat) === 'elsewhere';
  const mLabel = modelLabel(chat?.agent, chat?.model, agents);
  const etiqueta = partesEtiqueta(chat?.agent, chat?.model, agents, chat?.agentLabel);
  // arrastrar y soltar archivos/carpetas en cualquier parte de la conversación (escritorio); van al compositor
  const soltar = useSoltarArchivos((a) => composer.current?.adjuntar(a));

  // carga inicial
  useEffect(() => {
    pegado.current = true;
    setErrorCarga('');
    if (useStore.getState().messages[chatId]?.loaded) return;
    let vivo = true;
    api.messages(chatId, { limit: 50 }).then(
      (r) => { if (vivo) useStore.getState().setMessages(chatId, r.items, r.hasMore, 'replace', r.subagentes); },
      (e) => { if (vivo) setErrorCarga((e as Error).message); },
    );
    return () => { vivo = false; };
  }, [chatId]);

  // alerta de parada (límite, error, subagente parado…): si Pau tiene el chat abierto y a la vista, ya la ha visto
  // (el error sigue dentro del chat). La de «esperando permiso» no: sale mientras siga pendiente.
  const paradaVista = chat?.stop && chat.stop.kind !== 'permission' ? chat.stop.at : 0;
  useEffect(() => {
    if (!paradaVista) return;
    const marcar = () => { if (document.visibilityState === 'visible') void api.visto(chatId).catch(() => {}); };
    marcar();
    document.addEventListener('visibilitychange', marcar);
    return () => document.removeEventListener('visibilitychange', marcar);
  }, [chatId, paradaVista]);

  // si se abrió desde el buscador: ir al mensaje encontrado y resaltar las palabras
  useSaltoBusqueda(chatId, scroller, pegado);

  const alFondo = useCallback((suave = false) => {
    const el = scroller.current; if (!el) return;
    el.scrollTo({ top: el.scrollHeight, behavior: suave ? 'smooth' : 'auto' });
  }, []);

  // pegarse al fondo cuando crece el contenido (streaming incluido)
  useLayoutEffect(() => { if (pegado.current) alFondo(); }, [items, alFondo]);
  useEffect(() => {
    const c = contenido.current; if (!c) return;
    const ro = new ResizeObserver(() => { if (pegado.current) alFondo(); });
    ro.observe(c);
    return () => ro.disconnect();
  }, [alFondo, ms?.loaded]);

  const cargarViejos = async () => {
    if (cargandoViejos.current || !ms?.hasMore || !items.length) return;
    cargandoViejos.current = true;
    const el = scroller.current!;
    const alto = el.scrollHeight;
    try {
      const r = await api.messages(chatId, { before: items[0].id, limit: 50 });
      useStore.getState().setMessages(chatId, r.items, r.hasMore, 'prepend');
      requestAnimationFrame(() => { el.scrollTop += el.scrollHeight - alto; });
    } catch { /* */ } finally { cargandoViejos.current = false; }
  };

  const onScroll = () => {
    const el = scroller.current; if (!el) return;
    const d = el.scrollHeight - el.scrollTop - el.clientHeight;
    pegado.current = d < 64;
    setAbajo(d < 240);
    if (el.scrollTop < 300) void cargarViejos();
  };

  // attachments: imágenes; documents: adjuntos (PDF/texto); ambos ya subidos desde el Composer, solo con Claude
  const enviar = async (text: string, attachments?: Attachment[], documents?: UploadedDoc[]) => {
    if (/^\/(usage|cost|stats)\s*$/i.test(text) && kind === 'claude') { setUso(true); return; }
    // comandos que hace la propia app (iguales en el móvil, Windows y el navegador)
    if (/^\/model(\s|$)/i.test(text)) { setPicker(true); return; }
    if (/^\/(clear|new|reset)(\s|$)/i.test(text) && chat) {
      try {
        const c = await api.createChat({ agent: chat.agent, model: chat.model, group: chat.group });
        const st = useStore.getState();
        st.upsertChat(c);
        if (!st.messages[c.id]) st.setMessages(c.id, [], false, 'replace');
        history.pushState(null, '', `#/c/${encodeURIComponent(c.id)}`);
        window.dispatchEvent(new HashChangeEvent('hashchange'));
        toast('Chat nuevo, sin contexto (el anterior sigue en la lista)');
      } catch (e) { toast(`No se pudo crear el chat: ${(e as Error).message}`); }
      return;
    }
    const ren = text.match(/^\/(rename|name)(?:\s+([\s\S]*))?$/i);
    if (ren) {
      const title = (ren[2] || '').trim();
      if (!title) { toast('Escribe el nombre: /rename …'); composer.current?.setText('/rename '); return; }
      try { const s = await api.patch(chatId, { title }); if (s) useStore.getState().upsertChat(s); else if (chat) useStore.getState().upsertChat({ ...chat, title }); toast('Nombre cambiado'); }
      catch (e) { toast(`No se pudo renombrar: ${(e as Error).message}`); }
      return;
    }
    // /btw: pregunta aparte, como en Claude Code: no para lo que esté haciendo ni entra en la conversación
    if (/^\/btw(\s|$)/i.test(text)) {
      if (!PUEDE_BTW.has(kind)) { toast(`${nombreIA(kind)} no admite /btw`); return; }
      const q = text.replace(/^\/btw\s*/i, '').trim();
      if (!q) { toast('Escribe la pregunta: /btw …'); return; }
      setBtw({ q });
      api.btw(chatId, q).then(
        (r) => setBtw((b) => (b && b.q === q ? { q, r: r.response } : b)),
        (e) => setBtw((b) => (b && b.q === q ? { q, err: (e as Error).message } : b)),
      );
      return;
    }
    const parts: Part[] = [
      ...(attachments ?? []).map((a) => ({ type: 'image' as const, url: `/api/chats/${chatId}/attachments/${a.id}`, name: a.name, mime: a.mime })),
      { type: 'text', text },
      ...(documents ?? []).map((d) => ({ type: 'document' as const, url: d.url, name: d.name, mime: d.mime, size: d.size })),
    ];
    const local: Message = { id: `local-${Date.now()}`, role: 'user', createdAt: Date.now(), parts, ...(ocupado ? { queued: true } : {}) };
    useStore.getState().upsertMessage(chatId, local);
    pegado.current = true;
    requestAnimationFrame(() => alFondo(true));
    avisarSiRamBaja(chatId);
    if (fuera) toast(`Ojo: esta conversación se está usando ${enDispositivo(chat?.origin, chat?.activityHint).replace(/^En /, 'en ')}; puede quedar divergente.`);
    setEnviando(true);
    try { await api.send(chatId, text, attachments, undefined, documents); } catch (e) {
      toast(`No se pudo enviar: ${(e as Error).message}`);
      const st = useStore.getState().messages[chatId];
      if (st) useStore.getState().setMessages(chatId, st.items.filter((m) => m.id !== local.id), st.hasMore, 'replace', st.subViejos);
    } finally { setEnviando(false); }
  };

  // editar: Claude vuelve a justo antes de ese mensaje (olvida él y lo posterior) y su texto vuelve a la caja para corregirlo
  const editar = useCallback(async (mid: string) => {
    if (ocupado) { toast(`${nombreIA(kind)} está trabajando: páralo o espera a que termine para editar.`); return; }
    if (!window.confirm('¿Volver a este mensaje? Se borrará todo lo que vino después y podrás corregirlo y reenviarlo.')) return;
    try {
      const r = await api.rewind(chatId, mid);
      const st = useStore.getState().messages[chatId];
      const i = st ? st.items.findIndex((m) => m.id === mid) : -1;
      if (st && i >= 0) useStore.getState().setMessages(chatId, st.items.slice(0, i), st.hasMore, 'replace', st.subViejos);
      composer.current?.setText(r.text);
    } catch (e) { toast(`No se pudo editar: ${(e as Error).message}`); }
  }, [chatId, ocupado, kind]);

  const parar = async () => { try { await api.interrupt(chatId); } catch (e) { toast((e as Error).message); } };

  const cambiarModelo = async (agent: string, model?: string) => {
    if (chat && agent !== chat.agent && agent.startsWith('claude:')) {
      const antes = chat.agent;
      try {
        const s = await api.patch(chatId, { agent });
        useStore.getState().upsertChat(s ?? { ...chat, agent });
        toast(s && s.agent !== agent ? `Cambiará a ${agent.split(':')[1]} al acabar este turno` : `Cuenta: ${agent.split(':')[1]}`);
      } catch (e) { useStore.getState().upsertChat({ ...chat, agent: antes }); toast((e as Error).message); }
      return;
    }
    if (!chat || !model || model === chat.model) return;
    const antes = chat.model;
    useStore.getState().upsertChat({ ...chat, model });
    try { await api.patch(chatId, { model }); toast(`Modelo: ${modelLabel(chat.agent, model, agents)}`); } catch (e) {
      useStore.getState().upsertChat({ ...chat, model: antes }); toast((e as Error).message);
    }
  };

  const eliminar = async () => {
    setMenu(false);
    if (!chat || !window.confirm('¿Eliminar esta conversación? La de Claude se guarda en la papelera del servidor.')) return;
    try { await api.deleteChat(chatId); useStore.getState().removeChat(chatId); toast('Conversación eliminada'); onBack(); } catch (e) { toast((e as Error).message); }
  };

  const grupoActual = chat?.group ?? 'personal';
  const otro = otroGrupo(grupoActual);
  const mover = async () => {
    setMenu(false);
    if (!chat) return;
    useStore.getState().upsertChat({ ...chat, group: otro });
    try {
      await api.patch(chatId, { group: otro });
      toast(`Movida a ${NOMBRE_GRUPO[otro]}`, {
        label: 'Deshacer',
        run: () => { const c = useStore.getState().chats[chatId]; if (c) useStore.getState().upsertChat({ ...c, group: grupoActual }); void api.patch(chatId, { group: grupoActual }).catch((e) => toast((e as Error).message)); },
      });
    } catch (e) {
      useStore.getState().upsertChat({ ...chat, group: grupoActual }); toast((e as Error).message);
    }
  };

  const fijar = async () => {
    setMenu(false);
    if (!chat) return;
    const nuevo = !chat.pinned;
    useStore.getState().upsertChat({ ...chat, pinned: nuevo });
    try {
      await api.patch(chatId, { pinned: nuevo });
      toast(nuevo ? 'Fijada: no se cerrará sola' : 'Ya no está fijada');
    } catch (e) {
      useStore.getState().upsertChat({ ...chat, pinned: !nuevo }); toast((e as Error).message);
    }
  };

  // ocultar (o dejar de ocultar) este chat; la primera vez se crea la contraseña de ocultos
  const [crearClave, setCrearClave] = useState(false);
  const ocultar = async (forzar = false) => {
    setMenu(false);
    if (!chat) return;
    const nuevo = !chat.hidden;
    if (nuevo && !forzar && !useStore.getState().llaveOcultos) {
      try { if (!(await api.ocultos.estado()).configurada) { setCrearClave(true); return; } } catch (e) { toast((e as Error).message); return; }
    }
    useStore.getState().upsertChat({ ...chat, hidden: nuevo });
    try {
      await api.patch(chatId, { hidden: nuevo });
      toast(nuevo ? 'Oculta: ya no sale en la lista ni en el buscador' : 'Ya no está oculta');
    } catch (e) {
      useStore.getState().upsertChat({ ...chat, hidden: !nuevo }); toast((e as Error).message);
    }
  };

  const guardarTitulo = async () => {
    setRenombrar(false);
    const t = titulo.trim(); if (!chat || !t || t === chat.title) return;
    useStore.getState().upsertChat({ ...chat, title: t });
    try { await api.patch(chatId, { title: t }); } catch (e) { toast((e as Error).message); }
  };

  // los mensajes en cola no cuentan: Claude sigue escribiendo la respuesta de encima
  const leidos = items.filter((m) => !m.queued);
  const ultimoAsst = (() => { for (let i = leidos.length - 1; i >= 0; i--) if (leidos[i].role !== 'user') return leidos[i].id; return null; })();
  const ultimoEsUsuario = leidos.length > 0 && leidos[leidos.length - 1].role === 'user';
  // subagentes que siguen en segundo plano (el chat queda libre mientras, como en Claude Code)
  // todos los del chat (también los de mensajes aún sin cargar, que manda el servidor con la primera página)
  const listaSub = useMemo(() => subagentesDe(items, ms?.subViejos), [items, ms?.subViejos]);
  const subagentes = listaSub.filter((p) => p.status === 'running').length;
  const [verSubagentes, setVerSubagentes] = useState(false);
  // shells en segundo plano (Bash run_in_background / Monitor) que siguen corriendo; se abren también desde su fila
  const shells = items.slice(-40).reduce((n, m) => n + m.parts.filter((p) => p.type === 'tool' && p.shell?.state === 'running').length, 0);
  const [verShells, setVerShells] = useState<{ taskId: string | null } | null>(null);
  useEffect(() => {
    const f = (e: Event) => setVerShells({ taskId: (e as CustomEvent<string | undefined>).detail ?? null });
    window.addEventListener(VER_SHELL, f);
    return () => window.removeEventListener(VER_SHELL, f);
  }, []);
  const [subInicial, setSubInicial] = useState<string | null>(null);

  // ---- Panel lateral de documentos (como Claude/ChatGPT). Solo en escritorio y con sitio (>= 900 px). ----
  const [panelDoc, setPanelDoc] = useState<DocAbrir | null>(null);
  const [listaDocs, setListaDocs] = useState(false);
  const raiz = useRef<HTMLDivElement>(null);
  const docs = useMemo(() => documentosDe(items), [items]);
  const abrirDocChat = (d: DocAbrir) => abrirDoc(d);
  useEffect(() => {
    const f = (e: Event) => {
      const det = (e as CustomEvent<{ doc: DocAbrir; atendido: boolean }>).detail;
      if (movil || det.atendido) return;
      const ancho = raiz.current?.getBoundingClientRect().width ?? 0;
      if (ancho < 900) return;
      det.atendido = true;
      setPanelDoc(det.doc);
    };
    window.addEventListener(EV_PANEL, f);
    return () => window.removeEventListener(EV_PANEL, f);
  }, [movil]);
  const haySubagentes = listaSub.length > 0;
  // la fila de un subagente en la conversación pide abrir su tarjeta (para verlo y escribirle)
  useEffect(() => {
    const f = (e: Event) => { setSubInicial(String((e as CustomEvent).detail)); setVerSubagentes(true); };
    window.addEventListener(ABRIR_SUBAGENTE, f);
    return () => window.removeEventListener(ABRIR_SUBAGENTE, f);
  }, []);

  return (
    <div className={`chat-split ${panelDoc ? 'con-panel' : ''}`} ref={raiz}>
    <section className="chat" {...soltar.handlers}>
      {soltar.capa}
      <header className="chat-head">
        {movil ? <button type="button" className="icon-btn" onClick={onBack} aria-label="Volver"><IcBack /></button> : <span className="icon-btn-sp" />}
        <button type="button" className="chat-head-mid" onClick={() => mLabel && setPicker(true)} disabled={!mLabel}>
          <span className="chat-title">{chat?.title || 'Conversación'}</span>
          <span className="chat-sub">
            <AgentIcon kind={kind} size={15} />
            <EtiquetaSelector p={etiqueta} />
            {mLabel && <IcChevronDown size={12} />}
          </span>
        </button>
        {docs.length > 0 && (
          <div className="chat-docs">
            <button type="button" className={`chat-docs-btn ${listaDocs ? 'is-on' : ''}`} onClick={() => setListaDocs((v) => !v)} aria-label={`Archivos (${docs.length})`} title="Archivos de esta conversación">
              <IcFile size={17} /><span className="chat-docs-n">{docs.length}</span>
            </button>
            {listaDocs && <ListaDocs docs={docs} actual={panelDoc?.url} onElegir={(d) => abrirDocChat(d)} onCerrar={() => setListaDocs(false)} />}
          </div>
        )}
        <button type="button" className="icon-btn" onClick={() => setMenu(true)} aria-label="Opciones"><IcMore /></button>
      </header>

      <div className="chat-scroll" ref={scroller} onScroll={onScroll}>
        <div className="chat-inner" ref={contenido}>
          {chat?.native && (
            <div className="native-note">{chat.origin ? <><OriginIcon origin={chat.origin} size={14} /> Usada por última vez en: <b>{chat.origin}</b>.</> : 'Conversación antigua (no consta en qué dispositivo se usó).'} Si escribes, se retoma aquí.</div>
          )}
          {ms?.hasMore && <div className="older"><span className="spin" /></div>}
          {!ms?.loaded ? (errorCarga ? <ErrorPart text={`No se pudieron cargar los mensajes: ${errorCarga}`} /> : <EsqueletoChat />) : items.length === 0 && !activo ? (
            <div className="chat-empty"><Mark size={34} className="empty-mark" /><span>Escribe para empezar</span></div>
          ) : (
            items.map((m) => (
              <MessageView key={m.id} m={m} chatId={chatId} vivo={activo && m.id === ultimoAsst && !ultimoEsUsuario}
                onEdit={editable(kind, m.id) ? editar : undefined} />
            ))
          )}
          {status === 'waking_model' && (
            <div className="waking">
              <span className="waking-ic"><Mark size={22} spin /></span>
              <div>
                <div className="waking-t shimmer">Despertando el modelo…</div>
                <div className="waking-d">{detail || 'La primera vez puede tardar de 1 a 4 minutos.'}</div>
              </div>
            </div>
          )}
          {status === 'running' && <div className="working" aria-label="Trabajando"><Mark size={22} spin /></div>}
          {status === 'error' && detail && <ErrorPart text={detail} />}
        </div>
      </div>

      <div className="chat-foot">
        {!abajo && (
          <button type="button" className="to-bottom" onClick={() => { pegado.current = true; alFondo(true); }} aria-label="Ir al final"><IcDown size={18} /></button>
        )}
        {fuera && (
          <div className="elsewhere-note" role="status">
            <IcDevices size={16} />
            <span><b>Se está usando {enDispositivo(chat?.origin, chat?.activityHint).replace(/^En /, 'en ')}.</b> Si escribes aquí, la conversación puede quedar divergente.{chat?.activityHint ? <span className="elsewhere-hint"> ({chat.activityHint}).</span> : null}</span>
          </div>
        )}
        {subagentes > 0 && (
          <button type="button" className="bg-agents" onClick={() => setVerSubagentes(true)} aria-label="Ver los subagentes">
            <Mark size={15} spin /> <span className="bg-agents-t">{subagentes === 1 ? '1 subagente trabajando' : `${subagentes} subagentes trabajando`}{activo ? '' : ' en segundo plano'}</span>
            <span className="bg-agents-ver">Ver</span>
          </button>
        )}
        {shells > 0 && <ShellsPill n={shells} onClick={() => setVerShells({ taskId: null })} />}
        {btw && (
          <div className="btw-card" role="status">
            <div className="btw-head">
              <span className="btw-tag">/btw</span>
              <span className="btw-q">{btw.q}</span>
              <button type="button" className="icon-btn btw-x" onClick={() => setBtw(null)} aria-label="Cerrar"><IcX size={16} /></button>
            </div>
            <div className="btw-body">
              {btw.r ? <Markdown text={btw.r} /> : btw.err ? <ErrorPart text={btw.err} /> : <span className="shimmer">Pensando…</span>}
            </div>
          </div>
        )}
        <Composer
          ref={composer}
          running={activo}
          kind={kind}
          chipLabel={mLabel ? etiqueta : undefined}
          onChip={() => setPicker(true)}
          placeholder={status === 'waiting_answer' ? 'Responde arriba o escribe…' : `Responde a ${nombreIA(kind)}…`}
          onSend={enviar}
          comandos={comandos}
          onStop={parar}
          cargando={enviando}
          onUpload={kind === 'claude' ? (file) => api.uploadImage(chatId, file) : undefined}
          allowDocs
          chatId={chatId}
          borradorId={chatId}
          historial={historial}
        />
      </div>

      <AgentPicker open={picker} onClose={() => setPicker(false)} agents={agents} agent={chat?.agent ?? ''} model={chat?.model} onChange={cambiarModelo} soloModelo />
      <Subagentes open={verSubagentes} onClose={() => { setVerSubagentes(false); setSubInicial(null); }} lista={listaSub} inicial={subInicial}
        onEscribir={kind === 'claude' ? (p, texto) => enviar(mensajeASubagente(String((p.input as { description?: unknown } | null)?.description ?? p.title ?? 'subagente'), p.agentId!, texto)) : undefined} />
      <Shells open={!!verShells} onClose={() => setVerShells(null)} items={items} chatId={chatId} inicial={verShells?.taskId} />
      <UsoSheet open={uso} onClose={() => setUso(false)} account={(chat?.agent ?? '').split(':')[1] ?? ''} />
      <ClaveOcultos modo={crearClave ? 'crear' : null} onClose={() => setCrearClave(false)} onAbierto={() => {
        // recién creada desde aquí: se oculta este chat y los ocultos siguen cerrados
        useStore.getState().setLlaveOcultos(null);
        void ocultar(true);
      }} />
      <Sheet open={menu} onClose={() => setMenu(false)} title={chat?.title}>
        <div className="uso-note">Peso: <b>{peso(chat?.bytes) || '—'}</b> · Último dispositivo: <b>{chat?.origin || 'no consta'}</b></div>
        <div className="menu-list">
          <button type="button" className="menu-it" onClick={() => { setTitulo(chat?.title ?? ''); setMenu(false); setRenombrar(true); }}><IcPencil size={19} /> Renombrar</button>
          <button type="button" className="menu-it" onClick={() => void fijar()}>{chat?.pinned ? <><IcPinOff size={19} /> Quitar fijado</> : <><IcPin size={19} /> Fijar (no se cierra)</>}</button>
          <button type="button" className="menu-it" onClick={mover}><IcoGrupo g={otro} size={19} /> Mover a {NOMBRE_GRUPO[otro]}</button>
          <button type="button" className="menu-it" onClick={() => void ocultar()}>{chat?.hidden ? <><IcMostrar size={19} /> Dejar de ocultar</> : <><IcOcultar size={19} /> Ocultar</>}</button>
          {haySubagentes && <button type="button" className="menu-it" onClick={() => { setMenu(false); setSubInicial(null); setVerSubagentes(true); }}><Mark size={19} /> Subagentes</button>}
          {kind === 'claude' && <button type="button" className="menu-it" onClick={() => { setMenu(false); setUso(true); }}><IcMeter size={19} /> Uso de la cuenta</button>}
          <button type="button" className="menu-it menu-danger" onClick={eliminar}><IcTrash size={19} /> Eliminar</button>
        </div>
      </Sheet>
      <Sheet open={renombrar} onClose={() => setRenombrar(false)} title="Renombrar conversación">
        <form className="rename" onSubmit={(e) => { e.preventDefault(); void guardarTitulo(); }}>
          <input className="field" value={titulo} onChange={(e) => setTitulo(e.target.value)} autoFocus maxLength={120} />
          <button type="submit" className="btn btn-primary btn-block">Guardar</button>
        </form>
      </Sheet>
    </section>
    {panelDoc && <PanelDoc doc={panelDoc} docs={docs} onElegir={setPanelDoc} onCerrar={() => setPanelDoc(null)} />}
    </div>
  );
}
