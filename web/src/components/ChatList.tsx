import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import type { AgentTarget, ChatActivity, ChatGroup, ChatStop, ChatSummary } from '../../../shared/types';
import { api } from '../api';
import { sortedChats, useStore } from '../store';
import { toast } from '../toast';
import { actividad, enDispositivo, origenCorto, peso, filasAgrupadas, horaCorta, kindOf, ordenActividad, vibrar, type Fila } from '../util';
import { AgentIcon, IcAlert, IcArchive, IcCheck, IcClose, IcDevices, IcGear, IcLock, IcMore, IcMostrar, IcMover, IcNew, IcOcultar, IcPencil, IcPin, IcPinOff, IcSearch, IcSelAll, IcTrash, Mark, OriginIcon } from './Icons';
import { Sheet } from './Sheet';
import { abrirCapa, useCapa } from '../atras';
import { Ajustes } from './Ajustes';
import { IcoGrupo, MarcaGrupo, NOMBRE_GRUPO, SelectorGrupo, otroGrupo } from './Grupo';
import { SystemMeter } from './SystemMeter';
import { useBorrador } from './Composer';
import { SearchResults } from './SearchResults';
import { ClaveOcultos, IndicadorOcultos, useGestoOcultos, type ModoClave } from './Ocultos';
import { normalizar as norm } from '../busqueda';

const ESTADO: Record<string, { l: string; c: string }> = {
  running: { l: 'Trabajando', c: 'run' },
  waiting_permission: { l: 'Permiso', c: 'wait' },
  waiting_answer: { l: 'Pregunta', c: 'wait' },
  waking_model: { l: 'Despertando', c: 'wake' },
  error: { l: 'Error', c: 'err' },
};

export function StatusPill({ status }: { status: string }) {
  const e = ESTADO[status];
  if (!e) return null;
  return (
    <span className={`st st--${e.c}`}>
      {e.c === 'run' ? <span className="spin spin--xs" /> : <span className="st-dot" />}
      {e.l}
    </span>
  );
}

const PALABRA: Record<ChatActivity, string> = { working: 'Trabajando', waiting: 'Esperándote', open: 'Abierta', elsewhere: 'En otro dispositivo', none: '' };

/** Palabra discreta (gris) de la actividad en la línea secundaria. */
export function ActivityWord({ c }: { c: ChatSummary }) {
  if (c.status === 'error') return <StatusPill status="error" />;
  const a = actividad(c);
  if (a === 'none') return null;
  const t = c.status === 'waking_model' ? 'Despertando' : a === 'elsewhere' ? enDispositivo(c.origin, c.activityHint) : PALABRA[a];
  return <span className={`act act--${a}`} title={a === 'elsewhere' ? c.activityHint : undefined}>{t}</span>;
}

/** Puntito junto al icono del agente (verde suave si trabaja, ámbar si te espera, gris si está abierta). */
function ActivityDot({ a }: { a: ChatActivity }) {
  if (a === 'none') return null;
  if (a === 'elsewhere') return <span className="av-dot av-dot--elsewhere" aria-hidden><IcDevices size={9} /></span>;
  return <span className={`av-dot av-dot--${a}`} aria-hidden />;
}

/** Texto de la alerta: si ya pasó la hora de reanudar un límite, lo dice en vez de la hora */
export function textoParada(s: ChatStop, now = Date.now()): string {
  return s.until && s.until <= now ? s.text.replace(/ · vuelve .*$/, ' · ya puedes seguir') : s.text;
}

/** Alerta discreta en la línea gris: por qué se paró el chat (o un subagente/shell suyo). */
export function AlertaParada({ s }: { s: ChatStop }) {
  const t = textoParada(s);
  // «… · vuelve 14:10»: la hora no se recorta nunca (se recorta el motivo si no cabe)
  const i = t.lastIndexOf(' · ');
  const [motivo, cuando] = i > 0 && s.until ? [t.slice(0, i), t.slice(i)] : [t, ''];
  return (
    <span className={`row-stop row-stop--${s.kind}`} title={s.detail && s.detail !== t ? `${t}\n\n${s.detail}` : t}>
      <IcAlert size={12} />
      <span className="row-stop-t">{motivo}</span>
      {cuando && <span className="row-stop-cuando">{cuando}</span>}
    </span>
  );
}

const ChatRow = memo(function ChatRow({
  c, active, agents, conGrupo, selMode, marcado, onOpen, onMenu, onSeleccionar, onAlternar,
}: {
  c: ChatSummary; active: boolean; agents: AgentTarget[]; conGrupo: boolean;
  /** la lista está en modo selección (varios chats a la vez) */
  selMode: boolean; marcado: boolean;
  onOpen: (id: string) => void; onMenu: (c: ChatSummary) => void;
  /** mantener pulsado / clic derecho / Ctrl-Cmd+clic: entra en modo selección con este chat */
  onSeleccionar: (c: ChatSummary) => void;
  onAlternar: (c: ChatSummary) => void;
}) {
  const g = useRef<{ t?: ReturnType<typeof setTimeout>; x: number; y: number } | null>(null);
  const suprimir = useRef(false);
  // «mantener pulsado» de ESTE toque: cuándo empezó el dedo y si ya se hizo la acción.
  // En Android (Chrome y el WebView de la APK) el propio sistema también dispara «contextmenu» al
  // mantener pulsado, a los 400-500 ms según el móvil: casi a la vez que nuestro temporizador. Antes
  // cada uno hacía la acción por su cuenta, y si el temporizador llegaba primero el «contextmenu»
  // volvía a alternar el chat → vibraba pero la selección se quedaba vacía. Ahora es UNA acción por toque.
  const toque = useRef<{ desde: number; hecho: boolean; movido: boolean } | null>(null);
  const kind = kindOf(c.agent, agents);
  const act = actividad(c);
  const borrador = useBorrador(c.id);

  const cancelar = () => { clearTimeout(g.current?.t); g.current = null; };
  /** la acción de mantener pulsado, una sola vez por toque (la lance el temporizador o el «contextmenu») */
  const largo = (modoSel: boolean) => {
    const t = toque.current;
    if (!t || t.hecho || t.movido) return;
    t.hecho = true; suprimir.current = true; cancelar(); vibrar(15);
    if (modoSel) onAlternar(c); else onSeleccionar(c);
  };

  return (
    <div className="row-wrap">
      <div
        className={`row ${active && !selMode ? 'is-active' : ''} ${selMode ? 'is-selmode' : ''} ${marcado ? 'is-sel' : ''}`}
        role={selMode ? 'checkbox' : 'button'}
        aria-checked={selMode ? marcado : undefined}
        tabIndex={0}
        onPointerDown={(e) => {
          suprimir.current = false;
          clearTimeout(g.current?.t);
          if (e.pointerType === 'mouse') { toque.current = null; g.current = null; return; }
          toque.current = { desde: Date.now(), hecho: false, movido: false };
          const modoSel = selMode;
          g.current = { x: e.clientX, y: e.clientY, t: setTimeout(() => largo(modoSel), 450) };
        }}
        onPointerMove={(e) => {
          // si el dedo se mueve de verdad, se está desplazando la lista: no es «mantener pulsado»
          const s = g.current;
          if (!s) return;
          if (Math.abs(e.clientX - s.x) > 10 || Math.abs(e.clientY - s.y) > 10) { cancelar(); if (toque.current) toque.current.movido = true; }
        }}
        onPointerUp={cancelar}
        onPointerCancel={cancelar}
        onClick={(e) => {
          if (suprimir.current) { suprimir.current = false; return; }
          if (selMode) { onAlternar(c); return; }
          if (e.ctrlKey || e.metaKey) { onSeleccionar(c); return; }   // escritorio: Ctrl/Cmd+clic marca
          onOpen(c.id);
        }}
        onKeyDown={(e) => {
          if (e.key !== 'Enter' && e.key !== ' ') return;
          e.preventDefault();
          if (selMode) onAlternar(c); else onOpen(c.id);
        }}
        onContextMenu={(e) => {
          // nunca el menú nativo (ni selección de texto) del navegador o del WebView
          e.preventDefault();
          const t = toque.current;
          if (t && Date.now() - t.desde < 3000) {
            // viene de mantener pulsado con el dedo: si el temporizador ya lo hizo (o el dedo estaba
            // desplazando la lista), no hacer nada más
            largo(selMode);
            return;
          }
          // clic derecho con ratón
          suprimir.current = true;
          if (selMode) onAlternar(c); else onSeleccionar(c);
        }}
      >
        <span className="row-av">
          <AgentIcon kind={kind} size={38} /><ActivityDot a={act} />
          {selMode && <span className={`row-check ${marcado ? 'is-on' : ''}`} aria-hidden><IcCheck size={11} /></span>}
        </span>
        <div className="row-main">
          <div className="row-top">
            {c.pinned && <span className="row-pin" title="Fijado: no se cierra solo"><IcPin size={13} /></span>}
            <span className="row-title">{c.title || 'Sin título'}</span>
            <span className="row-time">{horaCorta(c.updatedAt)}</span>
          </div>
          {borrador
            ? <div className="row-prev"><span className="row-draft">Borrador:</span> {borrador}</div>
            : c.preview ? <div className="row-prev">{c.preview}</div> : null}
          <div className="row-meta">
            {conGrupo && <><MarcaGrupo g={c.group ?? 'personal'} /><span className="row-dot">·</span></>}
            {c.stop ? <AlertaParada s={c.stop} />
              : actividad(c) !== 'none' || c.status === 'error'
              ? <ActivityWord c={c} />
              : c.origin ? <span className="row-origin"><OriginIcon origin={c.origin} size={11} />{origenCorto(c.origin)}</span> : null}
            {c.bytes != null && !c.stop && <>{(c.origin || actividad(c) !== 'none' || c.status === 'error') && <span className="row-dot">·</span>}<span className="row-size">{peso(c.bytes)}</span></>}
          </div>
        </div>
        <button type="button" className="row-more" aria-label="Opciones" onClick={(e) => { e.stopPropagation(); onMenu(c); }}>
          <IcMore size={18} />
        </button>
      </div>
    </div>
  );
});

/** «Movida» / «3 movidas» para los avisos de las acciones en grupo. */
const cuantas = (n: number, una: string, varias: string) => (n === 1 ? una : `${n} ${varias}`);

function Esqueleto() {
  return (
    <div className="list-skel" aria-hidden>
      <div className="skel skel-h" />
      {Array.from({ length: 9 }).map((_, i) => (
        <div className="skel-row" key={i}>
          <div className="skel skel-av" />
          <div className="skel-lines">
            <div className="skel" style={{ width: `${55 + ((i * 37) % 35)}%` }} />
            <div className="skel skel-sm" style={{ width: `${70 + ((i * 23) % 25)}%` }} />
          </div>
        </div>
      ))}
    </div>
  );
}

export function ChatList({ activeId, onOpen, onNew, movil, aLaVista = true }: {
  activeId?: string; onOpen: (id: string) => void; onNew: () => void; movil: boolean;
  /** la lista es lo que se ve (en el móvil, no hay un chat abierto encima): solo entonces «atrás» cierra los ocultos */
  aLaVista?: boolean;
}) {
  const chatsMap = useStore((s) => s.chats);
  const nextCursor = useStore((s) => s.nextCursor);
  const listLoaded = useStore((s) => s.listLoaded);
  const agents = useStore((s) => s.agents);
  const grupo = useStore((s) => s.grupo);
  const filtro: ChatGroup | undefined = grupo === 'todos' ? undefined : grupo;
  const [q, setQ] = useState('');
  const [qDeb, setQDeb] = useState('');
  const [ajustes, setAjustes] = useState(false);
  const [borrar, setBorrar] = useState<ChatSummary | null>(null);
  const [cargandoMas, setCargandoMas] = useState(false);
  const [menu, setMenu] = useState<ChatSummary | null>(null);
  const [renombrar, setRenombrar] = useState<ChatSummary | null>(null);
  const [nuevoTitulo, setNuevoTitulo] = useState('');
  // selección múltiple (mantener pulsado): ids marcados; vacío = modo selección apagado
  const [sel, setSel] = useState<string[]>([]);
  const [moverSel, setMoverSel] = useState(false);
  const [borrarSel, setBorrarSel] = useState(false);
  const [masSel, setMasSel] = useState(false);
  const scroller = useRef<HTMLDivElement>(null);
  // ---------- chats ocultos (Ocultos.tsx): con la llave puesta, la lista enseña SOLO los ocultos ----------
  const llave = useStore((s) => s.llaveOcultos);
  const conn = useStore((s) => s.conn);
  const verOcultos = !!llave;
  const [clave, setClave] = useState<ModoClave | null>(null);
  const [menuOcultos, setMenuOcultos] = useState(false);
  /** chats que se iban a ocultar cuando aún no había contraseña: se ocultan al crearla */
  const pendientesOcultar = useRef<ChatSummary[]>([]);
  const pedirOcultos = useCallback(async () => {
    if (useStore.getState().llaveOcultos) return;
    try { const e = await api.ocultos.estado(); setClave(e.configurada ? 'abrir' : 'crear'); } catch (e) { toast((e as Error).message); }
  }, []);
  // buscador de verdad (títulos + contenido); en ocultos solo filtra por título (el servidor no los busca)
  const buscador = !!q.trim() && !verOcultos;
  // en la lista, «atrás» borra primero la búsqueda; si no hay nada abierto, la app se va a segundo plano
  useCapa(buscador, () => setQ(''));

  useEffect(() => { const t = setTimeout(() => setQDeb(q.trim()), 250); return () => clearTimeout(t); }, [q]);

  const lista = useMemo(() => {
    if (verOcultos) {
      const k = norm(qDeb);
      return sortedChats(chatsMap).filter((c) => c.hidden && (!k || norm(c.title || '').includes(k)));
    }
    const todos = sortedChats(chatsMap).filter((c) => !c.archived && !c.hidden);
    return filtro ? todos.filter((c) => (c.group ?? 'personal') === filtro) : todos;
  }, [chatsMap, filtro, verOcultos, qDeb]);
  const hayMas = !!nextCursor && !verOcultos;

  const cerrarOcultos = useCallback(() => {
    const k = useStore.getState().llaveOcultos;
    useStore.getState().setLlaveOcultos(null);
    setQ(''); setMenuOcultos(false);
    if (k) void api.ocultos.cerrar(k).catch(() => {});
    scroller.current?.scrollTo({ top: 0 });
  }, []);
  // «atrás» en la lista sale de los ocultos. No con useCapa: al cambiar de pantalla (abrir un chat) atras.ts
  // cierra todas las capas, y eso no debe cerrar los ocultos; en ese caso se vuelve a apuntar la capa.
  const [genCapa, setGenCapa] = useState(0);
  useEffect(() => {
    if (!verOcultos || !aLaVista) return;
    return abrirCapa(() => {
      // cierre por cambio de pantalla (hashchange), o «atrás» del navegador entre chats: se mantienen
      const porPantalla = (window as { event?: Event }).event?.type === 'hashchange';
      if (porPantalla || window.location.hash.replace(/^#\/?/, '') !== '') { setGenCapa((g) => g + 1); return; }
      cerrarOcultos();
    });
  }, [verOcultos, aLaVista, genCapa, cerrarOcultos]);
  // al abrirlos (y al reconectar): traer todos los ocultos al store
  useEffect(() => {
    if (!llave || conn !== 'open') return;
    let vivo = true;
    void (async () => {
      try {
        let cursor: string | null = null;
        do {
          const r = await api.chats({ ocultos: llave, cursor });
          if (!vivo) return;
          for (const c of r.items) useStore.getState().upsertChat(c);
          cursor = r.nextCursor;
        } while (cursor);
      } catch (e) {
        if (!vivo) return;
        useStore.getState().setLlaveOcultos(null);
        toast((e as Error).message);
      }
    })();
    return () => { vivo = false; };
  }, [llave, conn]);
  // si la app pasa más de 2 min en segundo plano, los ocultos se cierran solos
  useEffect(() => {
    if (!verOcultos) return;
    let desde = 0;
    const vis = () => {
      if (document.visibilityState === 'hidden') desde = Date.now();
      else if (desde && Date.now() - desde > 120_000) cerrarOcultos();
    };
    document.addEventListener('visibilitychange', vis);
    return () => document.removeEventListener('visibilitychange', vis);
  }, [verOcultos, cerrarOcultos]);
  const progresoGesto = useGestoOcultos(scroller, () => void pedirOcultos(), !verOcultos && sel.length === 0 && !q.trim());
  const filas = useMemo(() => {
    // las fijadas van arriba del todo; luego las activas (Esperándote > Trabajando > Abierta / En otro dispositivo); el resto, por fecha
    const fijadas = lista.filter((c) => c.pinned);
    const sinFijar = fijadas.length ? lista.filter((c) => !c.pinned) : lista;
    const activas = sinFijar.filter((c) => actividad(c) !== 'none');
    const cabeza: Fila[] = fijadas.length ? [{ k: 'h', label: 'Fijadas', key: 'h-fijadas' }, ...fijadas.map((c): Fila => ({ k: 'c', chat: c, key: c.id }))] : [];
    if (!activas.length) return [...cabeza, ...filasAgrupadas(sinFijar, true, hayMas)];
    activas.sort((a, b) => ordenActividad(actividad(a)) - ordenActividad(actividad(b)) || b.updatedAt - a.updatedAt);
    const resto = sinFijar.filter((c) => actividad(c) === 'none');
    const enUso: Fila[] = cabeza.length ? [{ k: 'h', label: 'En uso', key: 'h-enuso' }] : [];
    return [...cabeza, ...enUso, ...activas.map((c): Fila => ({ k: 'c', chat: c, key: c.id })), ...filasAgrupadas(resto, true, hayMas)];
  }, [lista, hayMas]);

  const cargarMas = useCallback(async () => {
    if (cargandoMas || !nextCursor) return;
    setCargandoMas(true);
    try {
      const r = await api.chats({ cursor: nextCursor });
      useStore.getState().setList(r.items, r.nextCursor, false);
    } catch { /* se reintentará al volver a llegar al final */ } finally { setCargandoMas(false); }
  }, [cargandoMas, nextCursor]);

  const v = useVirtualizer({
    count: filas.length,
    getScrollElement: () => scroller.current,
    estimateSize: (i) => (filas[i].k === 'h' ? 38 : filas[i].k === 'more' ? 64 : 82),
    overscan: 10,
    getItemKey: (i) => filas[i].key,
  });
  const vItems = v.getVirtualItems();
  const ultimo = vItems[vItems.length - 1]?.index ?? 0;
  useEffect(() => { if (!buscador && hayMas && ultimo >= filas.length - 6) void cargarMas(); }, [buscador, ultimo, hayMas, filas.length, cargarMas]);

  const mover = useCallback(async (c: ChatSummary, g: ChatGroup) => {
    setMenu(null);
    const antes = c.group ?? 'personal';
    if (g === antes) return;
    const aplicar = (x: ChatSummary) => { useStore.getState().upsertChat(x); };
    vibrar(10);
    aplicar({ ...c, group: g });
    try {
      await api.patch(c.id, { group: g });
      toast(`Movida a ${NOMBRE_GRUPO[g]}`, {
        label: 'Deshacer',
        run: () => { aplicar({ ...c, group: antes }); void api.patch(c.id, { group: antes }).catch((e) => toast((e as Error).message)); },
      });
    } catch (e) {
      aplicar({ ...c, group: antes });
      toast((e as Error).message);
    }
  }, []);

  const fijar = useCallback(async (c: ChatSummary) => {
    setMenu(null);
    const nuevo = !c.pinned;
    vibrar(10);
    useStore.getState().upsertChat({ ...c, pinned: nuevo });
    try {
      await api.patch(c.id, { pinned: nuevo });
      toast(nuevo ? 'Fijada: no se cerrará sola' : 'Ya no está fijada');
    } catch (e) {
      useStore.getState().upsertChat({ ...c, pinned: !nuevo });
      toast((e as Error).message);
    }
  }, []);

  // ---------- Selección múltiple (mantener pulsado, como WhatsApp o la app de Claude) ----------
  const selMode = sel.length > 0;
  const marcados = useMemo(() => new Set(sel), [sel]);
  const chatsSel = useMemo(() => sel.map((id) => chatsMap[id]).filter(Boolean), [sel, chatsMap]);
  const salirSel = useCallback(() => { setSel([]); setMasSel(false); setMoverSel(false); setBorrarSel(false); }, []);
  const seleccionar = useCallback((c: ChatSummary) => setSel((s) => (s.includes(c.id) ? s : [...s, c.id])), []);
  const alternar = useCallback((c: ChatSummary) => setSel((s) => (s.includes(c.id) ? s.filter((x) => x !== c.id) : [...s, c.id])), []);

  // «atrás» (botón del móvil, gesto de la APK o del navegador) cierra la selección en vez de salir
  // de la pantalla: va a la pila de «cosas abiertas» de ../atras.ts, por debajo de las hojas.
  useCapa(selMode, salirSel);

  // Esc en escritorio
  useEffect(() => {
    if (!selMode) return;
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); salirSel(); } };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [selMode, salirSel]);

  // al buscar, la lista se cambia por los resultados: no tiene sentido seguir seleccionando
  useEffect(() => { if (buscador) setSel([]); }, [buscador]);

  /** Encadena una llamada por chat (no hay endpoint en lote) y deshace lo que falle. */
  const enLote = useCallback(async (cs: ChatSummary[], cambio: (c: ChatSummary) => Partial<ChatSummary>, patch: (c: ChatSummary) => Promise<unknown>) => {
    const st = useStore.getState();
    for (const c of cs) st.upsertChat({ ...c, ...cambio(c) });
    let error: string | undefined;
    for (const c of cs) {
      try { await patch(c); } catch (e) { error = (e as Error).message; st.upsertChat(c); }
    }
    return error;
  }, []);

  const loteFijar = useCallback(async () => {
    const cs = chatsSel; if (!cs.length) return;
    const fijar = !cs.every((c) => c.pinned);
    salirSel(); vibrar(10);
    const error = await enLote(cs, () => ({ pinned: fijar }), (c) => api.patch(c.id, { pinned: fijar }));
    toast(error ?? (fijar
      ? cs.length === 1 ? 'Fijada: no se cerrará sola' : `${cs.length} conversaciones fijadas`
      : cs.length === 1 ? 'Ya no está fijada' : `${cs.length} conversaciones ya no están fijadas`));
  }, [chatsSel, enLote, salirSel]);

  const loteMover = useCallback(async (g: ChatGroup) => {
    const cs = chatsSel.filter((c) => (c.group ?? 'personal') !== g);
    const n = chatsSel.length;
    salirSel();
    if (!cs.length) { toast(`Ya ${n === 1 ? 'estaba' : 'estaban'} en ${NOMBRE_GRUPO[g]}`); return; }
    vibrar(10);
    const error = await enLote(cs, () => ({ group: g }), (c) => api.patch(c.id, { group: g }));
    if (error) { toast(error); return; }
    toast(`${cuantas(cs.length, 'Movida', 'movidas')} a ${NOMBRE_GRUPO[g]}`, {
      label: 'Deshacer',
      run: () => { void enLote(cs, (c) => ({ group: c.group ?? 'personal' }), (c) => api.patch(c.id, { group: c.group ?? 'personal' })).then((e) => e && toast(e)); },
    });
  }, [chatsSel, enLote, salirSel]);

  const loteArchivar = useCallback(async () => {
    const cs = chatsSel; if (!cs.length) return;
    salirSel(); vibrar(10);
    const error = await enLote(cs, () => ({ archived: true }), (c) => api.patch(c.id, { archived: true }));
    if (error) { toast(error); return; }
    toast(cuantas(cs.length, 'Conversación archivada', 'conversaciones archivadas'), {
      label: 'Deshacer',
      run: () => { void enLote(cs, () => ({ archived: false }), (c) => api.patch(c.id, { archived: false })).then((e) => e && toast(e)); },
    });
  }, [chatsSel, enLote, salirSel]);

  const loteBorrar = useCallback(async () => {
    const cs = chatsSel; if (!cs.length) return;
    salirSel();
    const st = useStore.getState();
    for (const c of cs) st.removeChat(c.id);
    let error: string | undefined;
    for (const c of cs) {
      try { await api.deleteChat(c.id); } catch (e) { error = (e as Error).message; st.upsertChat(c); }
    }
    toast(error ?? cuantas(cs.length, 'Conversación eliminada', 'conversaciones eliminadas'));
  }, [chatsSel, salirSel]);

  /** Ocultar (o dejar de ocultar) chats. La primera vez pide crear la contraseña de ocultos. */
  const ocultar = useCallback(async (cs: ChatSummary[], si: boolean) => {
    if (!cs.length) return;
    setMenu(null); salirSel();
    if (si && !useStore.getState().llaveOcultos) {
      try {
        const e = await api.ocultos.estado();
        if (!e.configurada) { pendientesOcultar.current = cs; setClave('crear'); return; }
      } catch (e) { toast((e as Error).message); return; }
    }
    vibrar(10);
    const error = await enLote(cs, () => ({ hidden: si }), (c) => api.patch(c.id, { hidden: si }));
    if (error) { toast(error); return; }
    toast(si ? cuantas(cs.length, 'Conversación oculta', 'conversaciones ocultas') : cuantas(cs.length, 'Ya no está oculta', 'ya no están ocultas'), {
      label: 'Deshacer',
      run: () => { void enLote(cs, () => ({ hidden: !si }), (c) => api.patch(c.id, { hidden: !si })).then((e) => e && toast(e)); },
    });
  }, [enLote, salirSel]);

  const guardarTitulo = async () => {
    const c = renombrar; if (!c) return;
    const t = nuevoTitulo.trim(); setRenombrar(null);
    if (!t || t === c.title) return;
    useStore.getState().upsertChat({ ...c, title: t });
    try { await api.patch(c.id, { title: t }); } catch (e) { toast((e as Error).message); }
  };

  const cargando = !listLoaded;
  const vacio = !cargando && filas.length === 0;
  const todosFijados = selMode && chatsSel.every((c) => c.pinned);

  return (
    <div className={`chatlist ${movil ? 'is-mobile' : ''}`}>
      {selMode ? (
        <header className="cl-head cl-selbar">
          <button type="button" className="icon-btn" onClick={salirSel} aria-label="Salir de la selección" title="Salir de la selección"><IcClose /></button>
          <span className="selbar-n">{sel.length} seleccionado{sel.length === 1 ? '' : 's'}</span>
          <div className="selbar-acc">
          <button type="button" className="icon-btn" onClick={() => void loteFijar()} aria-label={todosFijados ? 'Quitar fijado' : 'Fijar'} title={todosFijados ? 'Quitar fijado' : 'Fijar (no se cierran)'}>
            {todosFijados ? <IcPinOff /> : <IcPin />}
          </button>
          <button type="button" className="icon-btn" onClick={() => setMoverSel(true)} aria-label="Mover a un grupo" title="Mover a Personal o Trabajo"><IcMover /></button>
          <button type="button" className="icon-btn" onClick={() => void loteArchivar()} aria-label="Archivar" title="Archivar"><IcArchive /></button>
          <button type="button" className="icon-btn is-danger" onClick={() => setBorrarSel(true)} aria-label="Eliminar" title="Eliminar"><IcTrash /></button>
          <button type="button" className="icon-btn" onClick={() => setMasSel(true)} aria-label="Más opciones" title="Más opciones"><IcMore /></button>
          </div>
        </header>
      ) : verOcultos ? (
        <header className="cl-head cl-head--ocultos">
          <div className="cl-brand">
            <IcLock size={20} />
            <span className="cl-name">Ocultos</span>
          </div>
          <button type="button" className="icon-btn" onClick={() => setMenuOcultos(true)} aria-label="Opciones de ocultos" title="Opciones de ocultos"><IcMore /></button>
          <button type="button" className="icon-btn" onClick={cerrarOcultos} aria-label="Cerrar ocultos" title="Cerrar ocultos"><IcClose /></button>
        </header>
      ) : (
        <header className="cl-head">
          <div className="cl-brand">
            <Mark size={26} className="brand-mark" />
            <span className="cl-name">Jarvis</span>
          </div>
          <SystemMeter />
          <button type="button" className="icon-btn" onClick={() => setAjustes(true)} aria-label="Ajustes" title="Ajustes"><IcGear /></button>
          <button type="button" className="icon-btn" onClick={onNew} aria-label="Nuevo chat" title="Nuevo chat"><IcNew /></button>
        </header>
      )}
      {!verOcultos && <SelectorGrupo valor={grupo as ChatGroup} onCambio={(g) => { useStore.getState().setGrupo(g); scroller.current?.scrollTo({ top: 0 }); }} etiqueta="Filtrar por grupo" />}
      <div className="cl-search">
        <IcSearch size={17} />
        <input value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => { if (e.key === 'Escape') setQ(''); }} placeholder={verOcultos ? 'Buscar en ocultos' : 'Buscar conversaciones'} aria-label="Buscar" enterKeyHint="search" />
        {q && <button type="button" className="cl-clear" onClick={() => setQ('')} aria-label="Borrar búsqueda"><IcClose size={15} /></button>}
      </div>
      <div className="cl-scroll" ref={scroller}>
        <IndicadorOcultos p={progresoGesto} />
        {buscador ? <SearchResults q={q} qDeb={qDeb} activeId={activeId} onOpen={onOpen} /> : cargando ? <Esqueleto /> : vacio ? (
          <div className="cl-empty">
            <Mark size={40} className="empty-mark" />
            <div className="cl-empty-t">{verOcultos ? (qDeb ? `Ningún oculto coincide con «${qDeb}»` : 'No hay chats ocultos. Oculta uno desde su menú (⋯).') : qDeb ? `Nada coincide con «${qDeb}»` : filtro ? `Aún no hay conversaciones de ${NOMBRE_GRUPO[filtro].toLowerCase()}` : 'Aún no hay conversaciones'}</div>
            {!qDeb && !verOcultos && <button type="button" className="btn btn-soft" onClick={onNew}>Empezar una</button>}
          </div>
        ) : (
          <div style={{ height: v.getTotalSize(), position: 'relative' }}>
            {vItems.map((it) => {
              const f: Fila = filas[it.index];
              return (
                <div key={it.key} className="vrow" style={{ transform: `translateY(${it.start}px)`, height: it.size }}>
                  {f.k === 'h' ? <div className="cl-group">{f.label}</div>
                    : f.k === 'more' ? <div className="cl-more"><span className="spin" /></div>
                      : <ChatRow
                          c={f.chat} active={f.chat.id === activeId} agents={agents} conGrupo={!filtro}
                          selMode={selMode} marcado={marcados.has(f.chat.id)}
                          onOpen={onOpen} onMenu={setMenu} onSeleccionar={seleccionar} onAlternar={alternar}
                        />}
                </div>
              );
            })}
          </div>
        )}
      </div>
      {movil && !selMode && (
        <button type="button" className="fab" onClick={onNew}><IcNew size={19} /> Nuevo chat</button>
      )}

      <Sheet open={!!menu} onClose={() => setMenu(null)} title={menu?.title}>
        <div className="menu-list">
          <button type="button" className="menu-it" onClick={() => { setNuevoTitulo(menu!.title); setRenombrar(menu); setMenu(null); }}>
            <IcPencil size={19} /> Renombrar
          </button>
          {menu && (
            <button type="button" className="menu-it" onClick={() => void fijar(menu)}>
              {menu.pinned ? <><IcPinOff size={19} /> Quitar fijado</> : <><IcPin size={19} /> Fijar (no se cierra)</>}
            </button>
          )}
          {menu && (
            <button type="button" className="menu-it" onClick={() => void ocultar([menu], !menu.hidden)}>
              {menu.hidden ? <><IcMostrar size={19} /> Dejar de ocultar</> : <><IcOcultar size={19} /> Ocultar</>}
            </button>
          )}
          <button type="button" className="menu-it menu-danger" onClick={() => { setBorrar(menu); setMenu(null); }}>
            <IcTrash size={19} /> Eliminar
          </button>
          {menu && (() => { const otro = otroGrupo(menu.group ?? 'personal'); return (
            <button type="button" className="menu-it" onClick={() => mover(menu, otro)}>
              <IcoGrupo g={otro} size={19} /> Mover a {NOMBRE_GRUPO[otro]}
            </button>
          ); })()}
        </div>
      </Sheet>
      <Sheet open={!!borrar} onClose={() => setBorrar(null)} title="¿Eliminar la conversación?">
        <div className="uso-note">«{borrar?.title}» dejará de salir en la app. La de Claude se guarda en la papelera del servidor por si la necesitas.</div>
        <button type="button" className="btn btn-block btn-danger" onClick={async () => {
          const c = borrar; setBorrar(null); if (!c) return;
          useStore.getState().removeChat(c.id);
          try { await api.deleteChat(c.id); toast('Conversación eliminada'); } catch (e) { useStore.getState().upsertChat(c); toast((e as Error).message); }
        }}>Eliminar</button>
      </Sheet>
      <Sheet open={moverSel} onClose={() => setMoverSel(false)} title={`Mover ${cuantas(sel.length, '1 conversación', 'conversaciones')}`}>
        <div className="menu-list">
          {(['personal', 'trabajo'] as ChatGroup[]).map((g) => (
            <button key={g} type="button" className="menu-it" onClick={() => { setMoverSel(false); void loteMover(g); }}>
              <IcoGrupo g={g} size={19} /> Mover a {NOMBRE_GRUPO[g]}
            </button>
          ))}
        </div>
      </Sheet>
      <Sheet open={masSel} onClose={() => setMasSel(false)} title={`${sel.length} seleccionado${sel.length === 1 ? '' : 's'}`}>
        <div className="menu-list">
          <button type="button" className="menu-it" onClick={() => { setMasSel(false); setSel(lista.map((c) => c.id)); }}>
            <IcSelAll size={19} /> Seleccionar todos ({lista.length})
          </button>
          {chatsSel.length === 1 && (
            <button type="button" className="menu-it" onClick={() => { const c = chatsSel[0]; setMasSel(false); setNuevoTitulo(c.title); setRenombrar(c); setSel([]); }}>
              <IcPencil size={19} /> Renombrar
            </button>
          )}
          {chatsSel.length > 0 && (() => { const si = !chatsSel.every((c) => c.hidden); return (
            <button type="button" className="menu-it" onClick={() => void ocultar(chatsSel, si)}>
              {si ? <><IcOcultar size={19} /> Ocultar</> : <><IcMostrar size={19} /> Dejar de ocultar</>}
            </button>
          ); })()}
          <button type="button" className="menu-it" onClick={salirSel}>
            <IcClose size={19} /> Quitar la selección
          </button>
        </div>
      </Sheet>
      <Sheet open={borrarSel} onClose={() => setBorrarSel(false)} title={`¿Eliminar ${cuantas(sel.length, 'la conversación', 'conversaciones')}?`}>
        <div className="uso-note">
          {sel.length === 1 ? '«' + (chatsSel[0]?.title ?? '') + '» dejará' : `Las ${sel.length} dejarán`} de salir en la app. Las de Claude se guardan en la papelera del servidor por si las necesitas.
        </div>
        <button type="button" className="btn btn-block btn-danger" onClick={() => { setBorrarSel(false); void loteBorrar(); }}>
          Eliminar {sel.length === 1 ? '' : `las ${sel.length}`}
        </button>
      </Sheet>
      <Ajustes open={ajustes} onClose={() => setAjustes(false)} />
      <ClaveOcultos
        modo={clave}
        onClose={() => { setClave(null); pendientesOcultar.current = []; }}
        onAbierto={() => {
          // primera vez desde «Ocultar»: se ocultan los que esperaban y la lista sigue normal
          const cs = pendientesOcultar.current;
          pendientesOcultar.current = [];
          if (cs.length) { cerrarOcultos(); void ocultar(cs, true); }
          else scroller.current?.scrollTo({ top: 0 });
        }}
      />
      <Sheet open={menuOcultos} onClose={() => setMenuOcultos(false)} title="Chats ocultos">
        <div className="menu-list">
          <button type="button" className="menu-it" onClick={() => { setMenuOcultos(false); setClave('cambiar'); }}>
            <IcLock size={19} /> Cambiar la contraseña
          </button>
          <button type="button" className="menu-it" onClick={cerrarOcultos}>
            <IcClose size={19} /> Cerrar ocultos
          </button>
        </div>
      </Sheet>
      <Sheet open={!!renombrar} onClose={() => setRenombrar(null)} title="Renombrar conversación">
        <form className="rename" onSubmit={(e) => { e.preventDefault(); void guardarTitulo(); }}>
          <input className="field" value={nuevoTitulo} onChange={(e) => setNuevoTitulo(e.target.value)} autoFocus maxLength={120} />
          <button type="submit" className="btn btn-primary btn-block">Guardar</button>
        </form>
      </Sheet>
    </div>
  );
}
