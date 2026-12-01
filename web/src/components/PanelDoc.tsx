/** Panel lateral de documentos, como el de Claude y ChatGPT (19/11/2026, Pau: «quiero que como en
 *  claude y chat gpt tengas los documentos arriba y se abran a la derecha»).
 *  - En escritorio, al tocar un documento del chat se abre AQUÍ, a la derecha, y el chat sigue a la
 *    izquierda (más estrecho). En móvil o con la ventana estrecha se usa el visor a pantalla completa.
 *  - «Archivos» (cabecera del chat) lista todos los documentos de la conversación.
 *  - El borde izquierdo se arrastra para cambiar el ancho; se recuerda en este dispositivo. */
import { useEffect, useMemo, useRef, useState } from 'react';
import type { Message, Part } from '../../../shared/types';
import { descargar, peso, urlAdjunto } from '../util';
import { DocBadge, extension } from './docTipo';
import { IcChevronDown, IcDown, IcGlobe, IcX } from './Icons';
import { Previsualizacion } from './Previsualizacion';
import { urlEnPestana, type DocAbrir } from './visorApi';

type DocPart = Extract<Part, { type: 'document' }>;

/** Documentos de la conversación, del más reciente al más antiguo y sin repetir. */
export function documentosDe(items: Message[]): DocAbrir[] {
  const vistos = new Set<string>();
  const out: DocAbrir[] = [];
  for (let i = items.length - 1; i >= 0; i--) {
    const ps = items[i].parts.filter((p): p is DocPart => p.type === 'document');
    for (let j = ps.length - 1; j >= 0; j--) {
      const d = ps[j];
      const url = urlAdjunto(d.url);
      if (vistos.has(url)) continue;
      vistos.add(url);
      out.push({ url, name: d.name, mime: d.mime, size: d.size });
    }
  }
  return out;
}

const meta = (d: DocAbrir) => [extension(d.name).toUpperCase() || 'Archivo', peso(d.size)].filter(Boolean).join(' · ');

/** Lista desplegable de documentos (botón «Archivos» y título del panel). */
export function ListaDocs({ docs, actual, onElegir, onCerrar }: { docs: DocAbrir[]; actual?: string; onElegir: (d: DocAbrir) => void; onCerrar: () => void }) {
  const caja = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const fuera = (e: PointerEvent) => { if (caja.current && !caja.current.contains(e.target as Node)) onCerrar(); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') onCerrar(); };
    const t = setTimeout(() => document.addEventListener('pointerdown', fuera), 0);
    document.addEventListener('keydown', esc);
    return () => { clearTimeout(t); document.removeEventListener('pointerdown', fuera); document.removeEventListener('keydown', esc); };
  }, [onCerrar]);
  return (
    <div className="docs-pop" ref={caja} role="menu">
      <div className="docs-pop-t">Archivos de esta conversación</div>
      {docs.length === 0 ? <div className="docs-pop-vacio">Aún no hay archivos.</div> : (
        <div className="docs-pop-lista">
          {docs.map((d) => (
            <button key={d.url} type="button" role="menuitem" className={`docs-pop-it ${d.url === actual ? 'is-on' : ''}`} onClick={() => { onElegir(d); onCerrar(); }}>
              <DocBadge name={d.name} peque />
              <span className="docs-pop-txt"><span className="docs-pop-n" title={d.name}>{d.name}</span><span className="docs-pop-m">{meta(d)}</span></span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

const CLAVE_ANCHO = 'jc-panel-doc-ancho';
const anchoGuardado = () => { const n = Number(localStorage.getItem(CLAVE_ANCHO)); return n >= 0.25 && n <= 0.75 ? n : 0.5; };

export function PanelDoc({ doc, docs, onElegir, onCerrar }: { doc: DocAbrir; docs: DocAbrir[]; onElegir: (d: DocAbrir) => void; onCerrar: () => void }) {
  const [frac, setFrac] = useState(anchoGuardado);
  const [lista, setLista] = useState(false);
  const [arrastrando, setArrastrando] = useState(false);
  const panel = useRef<HTMLElement>(null);
  const otros = useMemo(() => docs.length > 1, [docs]);

  useEffect(() => {
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape' && !lista && !document.documentElement.classList.contains('con-visor')) onCerrar(); };
    document.addEventListener('keydown', esc);
    return () => document.removeEventListener('keydown', esc);
  }, [onCerrar, lista]);

  const empezar = (e: React.PointerEvent) => {
    const padre = panel.current?.parentElement;
    if (!padre) return;
    e.preventDefault();
    (e.target as HTMLElement).setPointerCapture(e.pointerId);
    setArrastrando(true);
    const r = padre.getBoundingClientRect();
    const mover = (ev: PointerEvent) => setFrac(Math.min(0.75, Math.max(0.25, (r.right - ev.clientX) / r.width)));
    const soltar = () => {
      setArrastrando(false);
      window.removeEventListener('pointermove', mover);
      window.removeEventListener('pointerup', soltar);
      setFrac((f) => { localStorage.setItem(CLAVE_ANCHO, String(f)); return f; });
    };
    window.addEventListener('pointermove', mover);
    window.addEventListener('pointerup', soltar);
  };

  return (
    <aside className={`doc-panel ${arrastrando ? 'is-arrastrando' : ''}`} ref={panel} style={{ width: `${Math.round(frac * 1000) / 10}%` }} aria-label={`Documento: ${doc.name}`}>
      <div className="doc-panel-borde" onPointerDown={empezar} onDoubleClick={() => { setFrac(0.5); localStorage.setItem(CLAVE_ANCHO, '0.5'); }} title="Arrastra para cambiar el ancho" />
      <header className="doc-panel-head">
        <div className="doc-panel-id">
          <button type="button" className={`doc-panel-tit ${otros ? '' : 'is-solo'}`} onClick={() => otros && setLista((v) => !v)} disabled={!otros} title={doc.name}>
            <DocBadge name={doc.name} peque />
            <span className="doc-panel-txt">
              <span className="doc-panel-n">{doc.name}</span>
              <span className="doc-panel-m">{meta(doc)}{otros ? ` · ${docs.length} archivos` : ''}</span>
            </span>
            {otros && <IcChevronDown size={14} />}
          </button>
          {lista && <ListaDocs docs={docs} actual={doc.url} onElegir={onElegir} onCerrar={() => setLista(false)} />}
        </div>
        <div className="doc-panel-acc">
          {urlEnPestana(doc.url, doc.name) && (
            <button type="button" className="icon-btn" onClick={() => window.open(urlEnPestana(doc.url, doc.name)!, '_blank', 'noreferrer')} aria-label="Abrir en una pestaña" title="Abrir en una pestaña"><IcGlobe size={18} /></button>
          )}
          <button type="button" className="icon-btn" onClick={() => descargar(doc.url, doc.name)} aria-label="Descargar" title="Descargar"><IcDown size={18} /></button>
          <button type="button" className="icon-btn" onClick={onCerrar} aria-label="Cerrar" title="Cerrar (Esc)"><IcX size={18} /></button>
        </div>
      </header>
      <div className="doc-panel-body">
        <Previsualizacion key={doc.url} url={doc.url} name={doc.name} mime={doc.mime} size={doc.size} ajuste="ancho" />
      </div>
    </aside>
  );
}
