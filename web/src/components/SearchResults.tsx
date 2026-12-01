import { memo, useEffect, useMemo, useState } from 'react';
import type { AgentTarget, SearchHit, SearchResult } from '../../../shared/types';
import { api } from '../api';
import { marcar, palabras, salto, trozosFragmento, type Trozo } from '../busqueda';
import { useStore } from '../store';
import { horaCorta, kindOf, origenCorto, peso } from '../util';
import { AgentIcon, IcArchive, IcSearch, OriginIcon } from './Icons';

function Marcado({ trozos }: { trozos: Trozo[] }) {
  return <>{trozos.map((t, i) => (t.hl ? <mark key={i} className="sr-hl">{t.t}</mark> : <span key={i}>{t.t}</span>))}</>;
}

const quien = (h: SearchHit) => {
  if (h.role === 'user') return 'Tú';
  const k = h.chat.agent.split(':')[0];
  return k === 'claude' ? 'Claude' : k === 'codex' ? 'Codex' : k === 'jarvis' ? 'Jarvis' : 'IA';
};

const Resultado = memo(function Resultado({ h, ws, active, agents, onOpen }: {
  h: SearchHit; ws: string[]; active: boolean; agents: AgentTarget[]; onOpen: (h: SearchHit) => void;
}) {
  const kind = kindOf(h.chat.agent, agents);
  const titulo = useMemo(() => marcar(h.chat.title || 'Sin título', ws), [h.chat.title, ws]);
  const frag = useMemo(() => (h.snippet ? trozosFragmento(h.snippet) : null), [h.snippet]);
  return (
    <button type="button" className={`sr-row ${active ? 'is-active' : ''}`} onClick={() => onOpen(h)}>
      <AgentIcon kind={kind} size={34} />
      <span className="sr-main">
        <span className="sr-top">
          <span className="sr-title"><Marcado trozos={titulo} /></span>
          <span className="sr-time">{horaCorta(h.at || h.chat.updatedAt)}</span>
        </span>
        {frag ? (
          <span className="sr-snip"><span className="sr-who">{quien(h)}:</span> <Marcado trozos={frag} /></span>
        ) : h.chat.preview ? <span className="sr-snip sr-snip--plain">{h.chat.preview}</span> : null}
        <span className="sr-meta">
          {h.chat.origin ? <span className="row-origin"><OriginIcon origin={h.chat.origin} size={11} />{origenCorto(h.chat.origin)}</span> : null}{h.chat.bytes != null && <>{h.chat.origin && <span className="row-dot">·</span>}<span className="row-size">{peso(h.chat.bytes)}</span></>}
          {!!h.count && h.count > 1 && <><span className="row-dot">·</span><span>{h.count} coincidencias</span></>}
          {h.chat.archived && <><span className="row-dot">·</span><span className="sr-arch"><IcArchive size={11} /> Archivada</span></>}
        </span>
      </span>
    </button>
  );
});

type Estado = { r: SearchResult | null; cargando: boolean; error: string; q: string };

/** Resultados del buscador: coincidencias de título primero y luego de contenido, con fragmento resaltado. */
export function SearchResults({ q, qDeb, activeId, onOpen }: { q: string; qDeb: string; activeId?: string; onOpen: (id: string) => void }) {
  const agents = useStore((s) => s.agents);
  const [st, setSt] = useState<Estado>({ r: null, cargando: true, error: '', q: '' });
  const [limite, setLimite] = useState(60);
  const [intento, setIntento] = useState(0);

  useEffect(() => { setLimite(60); }, [qDeb]);
  useEffect(() => {
    if (!qDeb) return;
    let vivo = true;
    setSt((s) => ({ ...s, cargando: true, error: '' }));
    api.search(qDeb, limite).then(
      (r) => vivo && setSt({ r, cargando: false, error: '', q: qDeb }),
      (e) => vivo && setSt((s) => ({ ...s, cargando: false, error: (e as Error).message, q: qDeb })),
    );
    return () => { vivo = false; };
  }, [qDeb, limite, intento]);

  const ws = useMemo(() => palabras(st.q || qDeb), [st.q, qDeb]);
  const escribiendo = q.trim() !== qDeb;
  const buscando = escribiendo || st.cargando;
  const items = st.r?.items ?? [];
  const titulos = items.filter((h) => h.match !== 'content');
  const contenido = items.filter((h) => h.match === 'content');

  const abrir = (h: SearchHit) => {
    salto.poner({ chatId: h.chat.id, messageId: h.messageId, q: st.q || qDeb });
    const s = useStore.getState();
    if (!s.chats[h.chat.id]) s.upsertChat(h.chat);
    onOpen(h.chat.id);
  };

  if (!st.r && buscando) {
    return (
      <div className="sr" aria-busy>
        <div className="sr-status"><span className="spin spin--xs" /><span className="shimmer">Buscando…</span></div>
      </div>
    );
  }
  if (st.error && !st.r) {
    return (
      <div className="sr-empty">
        <span className="sr-empty-ic"><IcSearch size={24} /></span>
        <div className="sr-empty-t">No se pudo buscar</div>
        <div className="sr-empty-d">{st.error}</div>
        <button type="button" className="btn btn-soft" onClick={() => setIntento((n) => n + 1)}>Reintentar</button>
      </div>
    );
  }
  if (!buscando && st.r && items.length === 0) {
    return (
      <div className="sr-empty">
        <span className="sr-empty-ic"><IcSearch size={24} /></span>
        <div className="sr-empty-t">Sin resultados</div>
        <div className="sr-empty-d">No hay nada con «{st.q}» ni en los títulos ni dentro de tus conversaciones.</div>
        {st.r.indexing && <div className="sr-note">Aún estoy preparando el índice; prueba de nuevo en un momento.</div>}
      </div>
    );
  }

  return (
    <div className={`sr ${buscando ? 'is-stale' : ''}`}>
      <div className="sr-status" aria-live="polite">
        {buscando ? <><span className="spin spin--xs" /><span className="shimmer">Buscando…</span></>
          : <span>{st.r!.total === 1 ? '1 conversación' : `${st.r!.total} conversaciones`}</span>}
        {st.r?.indexing && !buscando && <span className="sr-badge">preparando índice</span>}
      </div>
      {titulos.length > 0 && <div className="cl-group">En el título</div>}
      {titulos.map((h) => <Resultado key={h.chat.id} h={h} ws={ws} active={h.chat.id === activeId} agents={agents} onOpen={abrir} />)}
      {contenido.length > 0 && <div className="cl-group">En los mensajes</div>}
      {contenido.map((h) => <Resultado key={h.chat.id} h={h} ws={ws} active={h.chat.id === activeId} agents={agents} onOpen={abrir} />)}
      {st.r && st.r.total > items.length && limite < 200 && (
        <button type="button" className="sr-more" onClick={() => setLimite(200)} disabled={buscando}>
          Ver más resultados ({st.r.total - items.length})
        </button>
      )}
    </div>
  );
}
