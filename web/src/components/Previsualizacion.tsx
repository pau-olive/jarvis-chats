/** Contenido del visor cuando lo que se abre es un documento: PDF, hoja de cálculo, CSV, Word,
 *  texto/código, vídeo, audio, HTML o SVG. Todo se trae con fetch y se pinta aquí: nada se descarga al disco. */
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { descargar, peso } from '../util';
import { IcAlert, IcDown, IcFile, IcMas, IcMenos, Mark } from './Icons';
import { CodeBlock, Markdown } from './Markdown';
import { leerCsv, leerLibro, MAX_FILAS, type Hoja } from '../formatos/hoja';
import { leerDocx, type Bloque, type Trozo } from '../formatos/docx';
import { abrirPdf, type PdfDoc } from '../formatos/pdf';
import { soportado as zipSoportado } from '../formatos/zip';
import { extensionDe, PORQUE_NO, TOPE, vistaDe } from '../formatos/tipos';
import { VistaZip } from './VistaZip';

/* ---------- piezas comunes ---------- */

function Cargando({ texto = 'Abriendo…' }: { texto?: string }) {
  return <div className="prev-estado"><Mark size={26} spin /><span>{texto}</span></div>;
}

function Aviso({ texto, url, name, size }: { texto: string; url: string; name: string; size?: number }) {
  return (
    <div className="prev-aviso">
      <IcAlert size={22} />
      <p>{texto}</p>
      <button type="button" className="btn btn-primary" onClick={() => descargar(url, name)}>
        <IcDown size={16} /> Descargar{size ? ` · ${peso(size)}` : ''}
      </button>
    </div>
  );
}

function Tabla({ filas, recortada, total }: { filas: string[][]; recortada?: boolean; total?: number }) {
  if (!filas.length) return <div className="prev-estado"><IcFile size={22} /><span>Está vacío</span></div>;
  const [cab, ...resto] = filas;
  return (
    <>
      <div className="prev-tabla">
        <table>
          <thead><tr>{cab.map((c, i) => <th key={i}>{c}</th>)}</tr></thead>
          <tbody>{resto.map((f, i) => <tr key={i}>{f.map((c, j) => <td key={j}>{c}</td>)}</tr>)}</tbody>
        </table>
      </div>
      {recortada && <div className="prev-nota">Vista previa de las primeras {MAX_FILAS} filas{total ? ` de ${total}` : ''}. Descárgalo para verlo entero.</div>}
    </>
  );
}

/* ---------- hojas de cálculo ---------- */

function VistaHojas({ hojas }: { hojas: Hoja[] }) {
  const [n, setN] = useState(0);
  const h = hojas[Math.min(n, hojas.length - 1)];
  return (
    <>
      {hojas.length > 1 && (
        <div className="prev-pestanas" role="tablist">
          {hojas.map((x, i) => (
            <button key={i} type="button" role="tab" aria-selected={i === n} className={`prev-pestana ${i === n ? 'is-on' : ''}`} onClick={() => setN(i)}>{x.nombre}</button>
          ))}
        </div>
      )}
      <Tabla filas={h.filas} recortada={h.recortada} total={h.total} />
    </>
  );
}

/* ---------- PDF (pdf.js empaquetado: una página por canvas) ---------- */

function PaginaPdf({ doc, n, ancho }: { doc: PdfDoc; n: number; ancho: number }) {
  const caja = useRef<HTMLDivElement>(null);
  const [cerca, setCerca] = useState(n <= 2);
  const [alto, setAlto] = useState(Math.round(ancho * 1.414));

  useEffect(() => {
    if (cerca || !caja.current) return;
    const io = new IntersectionObserver((e) => { if (e.some((x) => x.isIntersecting)) { setCerca(true); io.disconnect(); } }, { rootMargin: '900px 0px' });
    io.observe(caja.current);
    return () => io.disconnect();
  }, [cerca]);

  useEffect(() => {
    if (!cerca) return;
    let vivo = true;
    let tarea: ReturnType<Awaited<ReturnType<PdfDoc['getPage']>>['render']> | null = null;
    void (async () => {
      const page = await doc.getPage(n);
      if (!vivo) return;
      const base = page.getViewport({ scale: 1 });
      const escala = ancho / base.width;
      const vp = page.getViewport({ scale: escala });
      setAlto(Math.round(vp.height));
      const lienzo = caja.current?.querySelector('canvas');
      if (!lienzo) return;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      lienzo.width = Math.round(vp.width * dpr);
      lienzo.height = Math.round(vp.height * dpr);
      const ctx = lienzo.getContext('2d');
      if (!ctx) return;
      ctx.scale(dpr, dpr);
      tarea = page.render({ canvasContext: ctx, viewport: vp, canvas: lienzo });
      try { await tarea.promise; } catch { /* cancelada o la página viene rota */ }
    })();
    return () => { vivo = false; try { tarea?.cancel(); } catch { /* */ } };
  }, [cerca, doc, n, ancho]);

  return (
    <div className="pdf-pag" ref={caja} style={{ width: ancho, height: alto }}>
      {cerca ? <canvas style={{ width: ancho, height: alto }} /> : <span className="pdf-num">{n}</span>}
    </div>
  );
}

function VistaPdf({ datos, url, name, size, ajuste = 'pagina' }: { datos: ArrayBuffer; url: string; name: string; size?: number; ajuste?: Ajuste }) {
  const [doc, setDoc] = useState<PdfDoc | null>(null);
  const [err, setErr] = useState('');
  const [zoom, setZoom] = useState(1);
  const caja = useRef<HTMLDivElement>(null);
  const [disponible, setDisponible] = useState(760);
  const [altoDisp, setAltoDisp] = useState(700);
  const [proporcion, setProporcion] = useState(1.414);   // alto / ancho de la 1.ª página (A4 por defecto)

  useEffect(() => {
    let vivo = true;
    let abierto: PdfDoc | null = null;
    abrirPdf(datos).then((d) => { if (vivo) { abierto = d; setDoc(d); } else void d.destroy(); })
      .catch((e: unknown) => vivo && setErr((e as Error).message || 'No se ha podido abrir el PDF'));
    return () => { vivo = false; void abierto?.destroy(); };
  }, [datos]);

  useEffect(() => {
    if (!doc) return;
    let vivo = true;
    void doc.getPage(1).then((p) => {
      const v = p.getViewport({ scale: 1 });
      if (vivo && v.width > 0) setProporcion(v.height / v.width);
    }).catch(() => { /* se queda en A4 */ });
    return () => { vivo = false; };
  }, [doc]);

  useEffect(() => {
    if (!caja.current) return;
    // Se mide la zona de páginas por DENTRO (clientWidth ya descuenta la barra de scroll y se le quita
    // el relleno), así la página cabe justa y no sale barra horizontal.
    const medir = () => {
      const c = caja.current;
      if (!c) return;
      const pg = c.querySelector<HTMLElement>('.pdf-pags');
      if (pg) {
        const cs = getComputedStyle(pg);
        setDisponible(Math.max(200, pg.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight) - 2));
        setAltoDisp(Math.max(200, pg.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom)));
      } else {
        setDisponible(Math.max(200, c.clientWidth - 44));
        setAltoDisp(Math.max(200, c.clientHeight - 90));
      }
    };
    const ro = new ResizeObserver(medir);
    ro.observe(caja.current);
    const pg = caja.current.querySelector('.pdf-pags');
    if (pg) ro.observe(pg);
    medir();
    return () => ro.disconnect();
  }, [doc]);

  // 19/11/2026 (Pau: «sigue muy mal ajustado»): al 100 % se ve la PÁGINA ENTERA: cabe a lo ancho
  // (menos relleno y barra de scroll, sin barra horizontal) y también a lo alto. Con + se amplía.
  const estrecho = disponible < 660;
  const porAncho = disponible;
  const porAlto = altoDisp / proporcion;
  // en el panel lateral (como en Claude/ChatGPT) se ajusta al ANCHO del panel y se lee bajando
  const ancho = Math.round(Math.max(200, Math.min(porAncho, estrecho || ajuste === 'ancho' ? porAncho : porAlto, 1000)) * zoom);
  if (err) return <Aviso texto={`No se ha podido abrir el PDF: ${err}`} url={url} name={name} size={size} />;
  return (
    <div className="pdf" ref={caja}>
      {!doc ? <Cargando texto="Abriendo el PDF…" /> : (
        <>
          <div className="pdf-barra">
            <span>{doc.numPages} {doc.numPages === 1 ? 'página' : 'páginas'}</span>
            <span className="pdf-zoom">
              <button type="button" aria-label="Reducir" onClick={() => setZoom((z) => Math.max(0.5, Math.round((z - 0.25) * 100) / 100))}><IcMenos size={15} /></button>
              <b>{Math.round(zoom * 100)}%</b>
              <button type="button" aria-label="Ampliar" onClick={() => setZoom((z) => Math.min(4, Math.round((z + 0.25) * 100) / 100))}><IcMas size={15} /></button>
            </span>
          </div>
          <div className="pdf-pags">
            {Array.from({ length: doc.numPages }, (_, i) => <PaginaPdf key={i} doc={doc} n={i + 1} ancho={ancho} />)}
          </div>
        </>
      )}
    </div>
  );
}

/* ---------- Word ---------- */

const trozo = (t: Trozo, i: number): ReactNode => {
  let n: ReactNode = t.t;
  if (t.mono) n = <code className="ic" key={i}>{n}</code>;
  if (t.b) n = <strong key={i}>{n}</strong>;
  if (t.i) n = <em key={i}>{n}</em>;
  if (t.href) n = <a key={i} href={t.href} target="_blank" rel="noreferrer noopener">{n}</a>;
  return <span key={i}>{n}</span>;
};

function VistaDocx({ bloques }: { bloques: Bloque[] }) {
  return (
    <div className="md doc-word">
      {bloques.map((b, i) => {
        if (b.k === 'img') return <img key={i} className="doc-word-img" src={b.url} alt={b.alt} />;
        if (b.k === 'tabla') return <div key={i} className="prev-tabla"><table><tbody>{b.filas.map((f, j) => <tr key={j}>{f.map((c, k) => (j === 0 ? <th key={k}>{c}</th> : <td key={k}>{c}</td>))}</tr>)}</tbody></table></div>;
        const hijos = b.trozos.map(trozo);
        if (b.titulo) {
          const H = (`h${Math.min(4, b.titulo + 1)}`) as 'h2';
          return <H key={i}>{hijos}</H>;
        }
        if (b.lista) return <div key={i} className="doc-word-li" style={b.sangria ? { marginLeft: b.sangria * 18 } : undefined}><span>•</span><p>{hijos}</p></div>;
        if (!b.trozos.length) return <p key={i} className="doc-word-vacio" />;
        return <p key={i} style={b.sangria ? { marginLeft: b.sangria * 18 } : undefined}>{hijos}</p>;
      })}
    </div>
  );
}

/* ---------- texto, código, markdown y json ---------- */

const LIMITE_TEXTO = 400_000;

function VistaTexto({ txt, ext, name }: { txt: string; ext: string; name: string }) {
  const esMd = ext === 'md' || ext === 'markdown';
  const [formato, setFormato] = useState(esMd);
  const cuerpo = useMemo(() => {
    const t = txt.length > LIMITE_TEXTO ? `${txt.slice(0, LIMITE_TEXTO)}\n\n… (recortado: descárgalo para verlo entero)` : txt;
    if (ext !== 'json' && ext !== 'ipynb') return t;
    try { return JSON.stringify(JSON.parse(t), null, 2); } catch { return t; }
  }, [txt, ext]);
  return (
    <>
      {esMd && (
        <div className="prev-pestanas">
          <button type="button" className={`prev-pestana ${formato ? 'is-on' : ''}`} onClick={() => setFormato(true)}>Formateado</button>
          <button type="button" className={`prev-pestana ${!formato ? 'is-on' : ''}`} onClick={() => setFormato(false)}>Texto</button>
        </div>
      )}
      {esMd && formato ? <Markdown text={cuerpo} /> : <CodeBlock code={cuerpo} lang={ext === 'ipynb' ? 'json' : ext} nombre={name} ampliable={false} />}
    </>
  );
}

/* ---------- HTML y SVG: siempre dentro de un iframe aislado ---------- */

function VistaAislada({ html, alto }: { html: string; alto?: boolean }) {
  return (
    <>
      <iframe className={`prev-iframe ${alto ? 'is-alto' : ''}`} sandbox="" srcDoc={html} title="Vista previa aislada" referrerPolicy="no-referrer" />
      <div className="prev-nota">Se enseña aislado (sin scripts ni conexión a la red) por seguridad.</div>
    </>
  );
}

/* ---------- lo que une todo ---------- */

type Estado =
  | { k: 'cargando' }
  | { k: 'error'; texto: string }
  | { k: 'aviso'; texto: string }
  | { k: 'pdf'; datos: ArrayBuffer }
  | { k: 'hojas'; hojas: Hoja[] }
  | { k: 'tabla'; filas: string[][]; recortada: boolean; total: number }
  | { k: 'docx'; bloques: Bloque[] }
  | { k: 'texto'; txt: string }
  | { k: 'html'; html: string; alto: boolean };

export type Ajuste = 'pagina' | 'ancho';

export function Previsualizacion({ url, name, mime, size, ajuste }: { url: string; name: string; mime?: string; size?: number; ajuste?: Ajuste }) {
  const vista = vistaDe(name, mime);
  const ext = extensionDe(name);
  const [st, setSt] = useState<Estado>({ k: 'cargando' });
  const [fallo, setFallo] = useState('');

  useEffect(() => {
    if (vista === 'video' || vista === 'audio' || vista === 'imagen' || vista === 'zip' || vista === 'no') return;
    const ac = new AbortController();
    let urls: string[] = [];
    void (async () => {
      try {
        const tope = TOPE[vista];
        if (tope && size != null && size > tope) { setSt({ k: 'aviso', texto: `Es muy grande para verlo aquí (${peso(size)}).` }); return; }
        if ((vista === 'hoja' || vista === 'docx') && !zipSoportado()) { setSt({ k: 'aviso', texto: 'Este navegador no sabe abrir el archivo por dentro.' }); return; }
        const r = await fetch(url, { signal: ac.signal });
        if (!r.ok) throw new Error(`El servidor ha respondido ${r.status}`);
        if (vista === 'pdf') setSt({ k: 'pdf', datos: await r.arrayBuffer() });
        else if (vista === 'hoja') setSt({ k: 'hojas', hojas: (await leerLibro(await r.arrayBuffer(), ext)).hojas });
        else if (vista === 'docx') { const d = await leerDocx(await r.arrayBuffer()); urls = d.urls; setSt({ k: 'docx', bloques: d.bloques }); }
        else if (vista === 'csv') setSt({ k: 'tabla', ...leerCsv(await r.text(), ext === 'tsv' ? '\t' : undefined) });
        else if (vista === 'html') setSt({ k: 'html', html: await r.text(), alto: true });
        else if (vista === 'svg') setSt({ k: 'html', html: await r.text(), alto: false });
        else setSt({ k: 'texto', txt: await r.text() });
      } catch (e) {
        if (ac.signal.aborted) return;
        setSt({ k: 'error', texto: (e as Error).message || 'No se ha podido abrir' });
      }
    })();
    return () => { ac.abort(); for (const u of urls) URL.revokeObjectURL(u); };
  }, [url, vista, ext, size]);

  if (vista === 'video') {
    return fallo ? <Aviso texto={fallo} url={url} name={name} size={size} /> : (
      <video className="prev-video" src={url} controls autoPlay playsInline onError={() => setFallo('El navegador no sabe reproducir este vídeo.')} />
    );
  }
  if (vista === 'audio') {
    return fallo ? <Aviso texto={fallo} url={url} name={name} size={size} /> : (
      <div className="prev-audio"><IcFile size={30} /><div className="prev-audio-n">{name}</div><audio src={url} controls autoPlay onError={() => setFallo('El navegador no sabe reproducir este audio.')} /></div>
    );
  }
  if (vista === 'zip') return <VistaZip url={url} name={name} size={size} ajuste={ajuste} />;
  if (vista === 'imagen') return <img className="prev-img" src={url} alt={name} />;
  if (vista === 'no') return <Aviso texto={PORQUE_NO[ext] ?? 'Este tipo de archivo no tiene vista previa.'} url={url} name={name} size={size} />;

  switch (st.k) {
    case 'cargando': return <Cargando />;
    case 'error': return <Aviso texto={`No se ha podido enseñar: ${st.texto}`} url={url} name={name} size={size} />;
    case 'aviso': return <Aviso texto={st.texto} url={url} name={name} size={size} />;
    case 'pdf': return <VistaPdf datos={st.datos} url={url} name={name} size={size} ajuste={ajuste} />;
    case 'hojas': return <VistaHojas hojas={st.hojas} />;
    case 'tabla': return <Tabla filas={st.filas} recortada={st.recortada} total={st.total} />;
    case 'docx': return <VistaDocx bloques={st.bloques} />;
    case 'texto': return <VistaTexto txt={st.txt} ext={ext} name={name} />;
    case 'html': return <VistaAislada html={st.html} alto={st.alto} />;
  }
}
