import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Message, Part } from '../../../shared/types';
import { Sheet } from './Sheet';
import { Markdown } from './Markdown';
import { Inline } from './Inline';
import { IcAlert, IcBack, IcCheck, IcChevron, IcChevronDown, IcSend, Mark } from './Icons';
import { esTelefono } from '../util';
import { useCapa } from '../atras';

type ToolPart = Extract<Part, { type: 'tool' }>;
/** escribir a un subagente (solo Claude: el agente principal se lo pasa con SendMessage) */
export type EscribirSubagente = (p: ToolPart, texto: string) => Promise<void> | void;

/** Otras partes de la app (la fila del subagente en la conversación) piden abrir su tarjeta con este evento */
export const ABRIR_SUBAGENTE = 'jc-abrir-subagente';
export function abrirSubagente(toolId: string) { window.dispatchEvent(new CustomEvent(ABRIR_SUBAGENTE, { detail: toolId })); }

const ES_SUBAGENTE = /^(Agent|Task)$/;

/**
 * Todos los subagentes del chat: los que siguen trabajando primero, luego los terminados (más recientes arriba).
 * `viejos`: tarjetas de mensajes aún no cargados que manda el servidor con la primera página (si no, los lanzados hace
 * muchos mensajes desaparecían de la lista y del botón; 23/11). Si una tarjeta está en los dos sitios, manda la cargada.
 */
export function subagentesDe(items: Message[], viejos?: Part[]): ToolPart[] {
  const todos: ToolPart[] = [];
  const vistos = new Set<string>();
  for (let i = items.length - 1; i >= 0; i--) {
    const ps = items[i].parts;
    for (let k = ps.length - 1; k >= 0; k--) {
      const p = ps[k];
      if (p.type === 'tool' && ES_SUBAGENTE.test(p.name) && !vistos.has(p.toolId)) { vistos.add(p.toolId); todos.push(p); }
    }
  }
  if (viejos) for (let k = viejos.length - 1; k >= 0; k--) {
    const p = viejos[k];
    if (p.type === 'tool' && ES_SUBAGENTE.test(p.name) && !vistos.has(p.toolId)) { vistos.add(p.toolId); todos.push(p); }
  }
  return [...todos.filter((p) => p.status === 'running'), ...todos.filter((p) => p.status !== 'running')];
}

function encargo(p: ToolPart): { desc?: string; prompt?: string; tipo?: string } {
  const i = (p.input ?? {}) as Record<string, unknown>;
  return {
    desc: typeof i.description === 'string' ? i.description : undefined,
    prompt: typeof i.prompt === 'string' ? i.prompt : undefined,
    tipo: typeof i.subagent_type === 'string' && i.subagent_type !== 'general-purpose' ? i.subagent_type : undefined,
  };
}

function usos(p: ToolPart) { return (p.steps ?? []).filter((s) => s.kind === 'tool').length; }

function Estado({ p, size = 15 }: { p: ToolPart; size?: number }) {
  if (p.status === 'running') return <Mark size={size} spin />;
  if (p.status === 'error') return <span className="sa-err"><IcAlert size={size} /></span>;
  return <span className="sa-ok"><IcCheck size={size} /></span>;
}

/** Lista de subagentes del chat; al tocar uno se ve su conversación en directo */
export function Subagentes({ open, onClose, lista, inicial, onEscribir }: { open: boolean; onClose: () => void; lista: ToolPart[]; inicial?: string | null; onEscribir?: EscribirSubagente }) {
  const [sel, setSel] = useState<string | null>(null);
  useEffect(() => { setSel(open ? inicial ?? null : null); }, [open, inicial]);
  const elegido = sel ? lista.find((p) => p.toolId === sel) : undefined;
  const enMarcha = lista.filter((p) => p.status === 'running').length;
  // con un subagente abierto, «atrás» vuelve a la lista de subagentes (y el siguiente cierra la hoja)
  useCapa(open && !!elegido, () => setSel(null));

  return (
    <Sheet open={open} onClose={onClose} title={elegido ? undefined : enMarcha ? `Subagentes · ${enMarcha} trabajando` : 'Subagentes'} className={elegido ? 'sheet-alta' : undefined}>
      {elegido ? <Vista p={elegido} onBack={() => setSel(null)} onEscribir={elegido.agentId ? onEscribir : undefined} /> : lista.length === 0 ? (
        <div className="uso-note">No hay subagentes en este chat.</div>
      ) : (
        <div className="sa-lista">
          {lista.map((p) => {
            const e = encargo(p);
            const ultimo = p.steps?.length ? p.steps[p.steps.length - 1] : undefined;
            const sub = p.status === 'running'
              ? (ultimo ? (ultimo.kind === 'tool' ? ultimo.title : ultimo.title.split('\n')[0]) : 'Empezando…')
              : (p.output ? p.output.split('\n')[0] : p.status === 'error' ? 'Ha fallado' : 'Terminado');
            const n = usos(p);
            return (
              <button key={p.toolId} type="button" className={`sa-it ${p.status === 'running' ? 'is-run' : ''}`} onClick={() => setSel(p.toolId)}>
                <span className="sa-ic"><Estado p={p} /></span>
                <span className="sa-main">
                  <span className="sa-t">{e.desc || p.title || 'Subagente'}</span>
                  <span className="sa-s"><Inline text={sub} /></span>
                  <span className="sa-m">{[e.tipo, n ? `${n} herramienta${n === 1 ? '' : 's'}` : ''].filter(Boolean).join(' · ')}</span>
                </span>
                <IcChevron size={15} />
              </button>
            );
          })}
        </div>
      )}
    </Sheet>
  );
}

/** Conversación de un subagente en tiempo real: el encargo, lo que va diciendo y haciendo, y su resultado */
function Vista({ p, onBack, onEscribir }: { p: ToolPart; onBack: () => void; onEscribir?: EscribirSubagente }) {
  const e = encargo(p);
  const [verEncargo, setVerEncargo] = useState(false);
  const fin = useRef<HTMLDivElement>(null);
  const pegado = useRef(true);
  const pasos = p.steps ?? [];

  // como un chat: si estás abajo, sigue bajando con cada paso nuevo; si has subido a leer, no te mueve
  useLayoutEffect(() => {
    if (pegado.current) fin.current?.scrollIntoView({ block: 'end' });
  }, [pasos.length, p.status, p.output]);

  // lo enviado se ve al momento (atenuado) hasta que el subagente lo recibe y sale como paso de verdad
  const dePau = pasos.filter((s) => s.kind === 'msg' && s.from === 'pau').length;
  const [enviando, setEnviando] = useState<{ texto: string; base: number }[]>([]);
  const pendientes = enviando.filter((x) => x.base >= dePau);
  const escribir = async (texto: string) => {
    if (!onEscribir) return;
    setEnviando((l) => [...l, { texto, base: dePau }]);
    pegado.current = true;
    try { await onEscribir(p, texto); } catch { setEnviando((l) => l.filter((x) => x.texto !== texto)); }
  };
  useEffect(() => {
    const sc = fin.current?.closest('.sheet-body');
    if (!sc) return;
    const f = () => { pegado.current = sc.scrollHeight - sc.scrollTop - sc.clientHeight < 80; };
    sc.addEventListener('scroll', f, { passive: true });
    return () => sc.removeEventListener('scroll', f);
  }, []);

  return (
    <div className="sa-vista">
      <div className="sa-head">
        <button type="button" className="icon-btn" onClick={onBack} aria-label="Volver a la lista"><IcBack size={19} /></button>
        <div className="sa-head-t">
          <div className="sa-t">{e.desc || p.title || 'Subagente'}</div>
          <div className="sa-m">{p.status === 'running' ? 'Trabajando en directo' : p.status === 'error' ? 'Ha fallado' : 'Terminado'}{e.tipo ? ` · ${e.tipo}` : ''}{usos(p) ? ` · ${usos(p)} herramienta${usos(p) === 1 ? '' : 's'}` : ''}</div>
        </div>
        <span className="sa-ic"><Estado p={p} size={17} /></span>
      </div>

      {e.prompt && (
        <div className="sa-encargo">
          <button type="button" className="sa-encargo-b" onClick={() => setVerEncargo(!verEncargo)} aria-expanded={verEncargo}>
            Encargo {verEncargo ? <IcChevronDown size={13} /> : <IcChevron size={13} />}
          </button>
          {verEncargo ? <Markdown text={e.prompt} /> : <div className="sa-encargo-p">{e.prompt.split('\n').find((l) => l.trim()) ?? ''}</div>}
        </div>
      )}

      <div className="sa-pasos">
        {pasos.length === 0 && p.status === 'running' && <div className="sa-paso-tool"><span className="spin" /> Empezando…</div>}
        {pasos.map((s, i) => s.kind === 'msg'
          ? <MensajeAlSubagente key={s.id ?? i} texto={s.title} quien={s.from === 'pau' ? 'Tú' : 'Claude'} />
          : s.kind === 'text'
          ? <div key={s.id ?? i} className="sa-paso-txt"><Markdown text={s.title} /></div>
          : (
            <div key={s.id ?? i} className={`sa-paso-tool ${s.status ? `is-${s.status}` : ''}`}>
              <span className="sub-dot">{s.status === 'running' ? <span className="spin" /> : s.status === 'error' ? <IcAlert size={13} /> : '•'}</span>
              <Inline text={s.title} />
            </div>
          ))}
        {p.status === 'running' && pasos.length > 0 && <div className="sa-vivo"><Mark size={16} spin /></div>}
        {p.status !== 'running' && p.output && (
          <div className={`sa-resultado ${p.status === 'error' ? 'is-err' : ''}`}>
            <div className="sa-resultado-t">{p.status === 'error' ? 'Error' : 'Resultado'}</div>
            <Markdown text={p.output} />
          </div>
        )}
        {pendientes.map((x, i) => <MensajeAlSubagente key={`pend-${i}`} texto={x.texto} quien="Tú" pendiente />)}
      </div>
      <div ref={fin} />
      {onEscribir && <CajaSubagente onSend={escribir} />}
    </div>
  );
}

function MensajeAlSubagente({ texto, quien, pendiente }: { texto: string; quien: string; pendiente?: boolean }) {
  return (
    <div className={`sa-msg ${pendiente ? 'is-pend' : ''}`}>
      <div className="sa-msg-q">{quien}{pendiente ? ' · Claude se lo está pasando…' : ''}</div>
      <div className="bubble">{texto}</div>
    </div>
  );
}

/** «Escribir al subagente»: le llega por el agente principal (SendMessage); si ya había terminado, se reanuda */
function CajaSubagente({ onSend }: { onSend: (texto: string) => void }) {
  const [t, setT] = useState('');
  const ta = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const el = ta.current; if (!el) return;
    el.style.height = 'auto'; el.style.height = `${Math.min(el.scrollHeight, 160)}px`;
  }, [t]);
  const enviar = () => { const x = t.trim(); if (!x) return; setT(''); onSend(x); };
  return (
    <div className="sa-caja">
      <div className="composer sa-composer">
        <textarea ref={ta} rows={1} value={t} placeholder="Escribe al subagente…" aria-label="Escribir al subagente"
          onChange={(e) => setT(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && !esTelefono()) { e.preventDefault(); enviar(); } }} />
        <button type="button" className="send sa-send" onClick={enviar} disabled={!t.trim()} aria-label="Enviar al subagente"><IcSend size={18} /></button>
      </div>
      <div className="sa-caja-nota">Se lo pasa Claude con SendMessage; si ya había terminado, vuelve a ponerse en marcha.</div>
    </div>
  );
}
