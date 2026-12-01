/** 26/11/2026 (Pau: «que pueda abrir los zip y previsualizar lo de dentro sin descargarlo»):
 *  un .zip se abre en el visor como un explorador de carpetas. Solo se baja el índice del zip (Range)
 *  y, al tocar un archivo, solo ese archivo; se descomprime en el navegador y se enseña con la misma
 *  previsualización de siempre (PDF, Excel, Word, imágenes, vídeo, código… y otro zip dentro). */
import { useEffect, useMemo, useState } from 'react';
import { descargar, peso } from '../util';
import { useCapa } from '../atras';
import { extraer, indiceZip, lectorRemoto, soportado, type Entrada, type Lector } from '../formatos/zip';
import { extensionDe } from '../formatos/tipos';
import { DocBadge } from './docTipo';
import { IcAlert, IcBack, IcChevron, IcDown, IcLock, IcSearch, Mark } from './Icons';
import { Previsualizacion, type Ajuste } from './Previsualizacion';

/** Más que esto descomprimido en memoria es pedirle demasiado al móvil: se ofrece bajar el zip. */
const TOPE_ARCHIVO = 400 * 1024 * 1024;
const BASURA = /(^|\/)(__MACOSX\/|\.DS_Store$|Thumbs\.db$|desktop\.ini$)/i;

const MIME: Record<string, string> = {
  pdf: 'application/pdf', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', bmp: 'image/bmp',
  avif: 'image/avif', svg: 'image/svg+xml', mp4: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime', m4v: 'video/mp4', ogv: 'video/ogg',
  mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', oga: 'audio/ogg', m4a: 'audio/mp4', aac: 'audio/aac', flac: 'audio/flac', opus: 'audio/ogg',
  zip: 'application/zip', json: 'application/json', html: 'text/html', htm: 'text/html', csv: 'text/csv', txt: 'text/plain',
};

interface Nodo { nombre: string; ruta: string; carpeta: boolean; e?: Entrada; tam: number; n: number }

/** Hijos directos de una carpeta (las carpetas salen aunque el zip no traiga su entrada propia). */
function hijosDe(entradas: Entrada[], ruta: string): Nodo[] {
  const m = new Map<string, Nodo>();
  for (const e of entradas) {
    if (!e.nombre.startsWith(ruta) || e.nombre === ruta) continue;
    const resto = e.nombre.slice(ruta.length);
    const i = resto.indexOf('/');
    if (i >= 0) {
      const nom = resto.slice(0, i);
      const r = ruta + nom + '/';
      const c = m.get(r) ?? { nombre: nom, ruta: r, carpeta: true, tam: 0, n: 0 };
      if (!e.carpeta) { c.tam += e.sin; c.n++; }
      m.set(r, c);
    } else m.set(e.nombre, { nombre: resto, ruta: e.nombre, carpeta: false, e, tam: e.sin, n: 1 });
  }
  return [...m.values()].sort((a, b) => (a.carpeta === b.carpeta ? a.nombre.localeCompare(b.nombre, 'es', { numeric: true }) : a.carpeta ? -1 : 1));
}

type Abierto = { e: Entrada; nombre: string; url?: string; err?: string };

export function VistaZip({ url, name, size, ajuste }: { url: string; name: string; size?: number; ajuste?: Ajuste }) {
  const [lector, setLector] = useState<Lector | null>(null);
  const [entradas, setEntradas] = useState<Entrada[] | null>(null);
  const [err, setErr] = useState('');
  const [ruta, setRuta] = useState('');
  const [busca, setBusca] = useState('');
  const [abierto, setAbierto] = useState<Abierto | null>(null);

  useEffect(() => {
    if (!soportado()) { setErr('Este navegador no sabe abrir el zip por dentro.'); return; }
    const ac = new AbortController();
    void (async () => {
      try {
        const l = await lectorRemoto(url, ac.signal);
        const es = (await indiceZip(l)).filter((e) => !BASURA.test(e.nombre) && !e.nombre.split('/').includes('..'));
        if (ac.signal.aborted) return;
        // si todo cuelga de una única carpeta, se entra directamente en ella
        const raiz = hijosDe(es, '');
        setLector(l); setEntradas(es);
        if (raiz.length === 1 && raiz[0].carpeta) setRuta(raiz[0].ruta);
      } catch (e) { if (!ac.signal.aborted) setErr((e as Error).message || 'No se ha podido abrir el zip'); }
    })();
    return () => ac.abort();
  }, [url]);

  // el blob del archivo abierto se libera al cerrarlo
  useEffect(() => () => { if (abierto?.url) URL.revokeObjectURL(abierto.url); }, [abierto?.url]);

  const cerrar = () => setAbierto(null);
  useCapa(!!abierto, cerrar);

  const abrir = async (e: Entrada) => {
    const nombre = e.nombre.split('/').pop() || e.nombre;
    if (e.sin > TOPE_ARCHIVO) { setAbierto({ e, nombre, err: `Es muy grande para abrirlo aquí (${peso(e.sin)}): descarga el zip entero.` }); return; }
    setAbierto({ e, nombre });
    try {
      const datos = await extraer(lector!, e);
      const blob = new Blob([datos as BlobPart], { type: MIME[extensionDe(nombre)] || 'application/octet-stream' });
      const u = URL.createObjectURL(blob);
      setAbierto((a) => (a?.e === e ? { e, nombre, url: u } : (URL.revokeObjectURL(u), a)));
    } catch (x) {
      setAbierto((a) => (a?.e === e ? { e, nombre, err: (x as Error).message || 'No se ha podido sacar del zip' } : a));
    }
  };

  const total = useMemo(() => (entradas ?? []).reduce((s, e) => (e.carpeta ? s : s + e.sin), 0), [entradas]);
  const nArch = useMemo(() => (entradas ?? []).filter((e) => !e.carpeta).length, [entradas]);
  const lista: Nodo[] = useMemo(() => {
    if (!entradas) return [];
    const q = busca.trim().toLowerCase();
    if (q) return entradas.filter((e) => !e.carpeta && e.nombre.toLowerCase().includes(q)).slice(0, 500)
      .map((e) => ({ nombre: e.nombre, ruta: e.nombre, carpeta: false, e, tam: e.sin, n: 1 }));
    return hijosDe(entradas, ruta);
  }, [entradas, ruta, busca]);

  if (err) {
    return (
      <div className="prev-aviso">
        <IcAlert size={22} /><p>No se ha podido abrir el zip: {err}</p>
        <button type="button" className="btn btn-primary" onClick={() => descargar(url, name)}><IcDown size={16} /> Descargar{size ? ` · ${peso(size)}` : ''}</button>
      </div>
    );
  }
  if (!entradas) return <div className="prev-estado"><Mark size={26} spin /><span>Abriendo el zip…</span></div>;

  if (abierto) {
    return (
      <div className="zip-abierto">
        <div className="zip-barra">
          <button type="button" className="zip-volver" onClick={cerrar} aria-label="Volver al zip"><IcBack size={16} /><span>{name}</span></button>
          <span className="zip-ruta" title={abierto.e.nombre}>{abierto.nombre}</span>
          {abierto.url && (
            <button type="button" className="zip-bajar" onClick={() => descargar(abierto.url!, abierto.nombre)} aria-label={`Descargar ${abierto.nombre}`} title="Descargar este archivo">
              <IcDown size={16} />
            </button>
          )}
        </div>
        {abierto.err ? <div className="prev-aviso"><IcAlert size={22} /><p>{abierto.err}</p></div>
          : !abierto.url ? <div className="prev-estado"><Mark size={26} spin /><span>Sacándolo del zip…</span></div>
            : <Previsualizacion key={abierto.url} url={abierto.url} name={abierto.nombre} size={abierto.e.sin} ajuste={ajuste} />}
      </div>
    );
  }

  const trozos = ruta.split('/').filter(Boolean);
  return (
    <div className="zip">
      <div className="zip-cab">
        <div className="zip-migas">
          <button type="button" className={trozos.length ? '' : 'is-on'} onClick={() => setRuta('')}>{name}</button>
          {trozos.map((t, i) => (
            <span key={i}><IcChevron size={12} />
              <button type="button" className={i === trozos.length - 1 ? 'is-on' : ''} onClick={() => setRuta(trozos.slice(0, i + 1).join('/') + '/')}>{t}</button>
            </span>
          ))}
        </div>
        <div className="zip-info">{nArch} {nArch === 1 ? 'archivo' : 'archivos'} · {peso(total)} descomprimido</div>
        {nArch > 12 && (
          <label className="zip-busca"><IcSearch size={15} />
            <input type="search" value={busca} onChange={(e) => setBusca(e.target.value)} placeholder="Buscar dentro del zip" />
          </label>
        )}
      </div>
      {!lista.length ? <div className="prev-estado"><span>{busca ? 'Nada coincide' : 'Carpeta vacía'}</span></div> : (
        <ul className="zip-lista">
          {lista.map((n) => (
            <li key={n.ruta}>
              <button type="button" className="zip-fila" onClick={() => (n.carpeta ? (setRuta(n.ruta), setBusca('')) : n.e && void abrir(n.e))}>
                {n.carpeta ? <span className="doc-card-tipo doc-tipo--carpeta is-peque" aria-hidden><CarpetaIc /></span> : <DocBadge name={n.nombre} peque />}
                <span className="zip-nom" title={n.ruta}>{n.nombre}</span>
                <span className="zip-meta">
                  {n.e?.cifrado && <IcLock size={13} />}
                  {n.carpeta ? `${n.n} ${n.n === 1 ? 'archivo' : 'archivos'}` : peso(n.tam)}
                </span>
                {n.carpeta && <IcChevron size={14} />}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

const CarpetaIc = () => (
  <svg width={14} height={14} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round">
    <path d="M3.5 7.5a2 2 0 0 1 2-2H9l2 2.5h7.5a2 2 0 0 1 2 2v7.5a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z" />
  </svg>
);
