/** Visor a pantalla completa: imágenes con zoom, documentos previsualizados, código y tablas ampliadas.
 *  Se monta una sola vez (App.tsx) y se abre desde cualquier sitio con `abrirVisor(...)`.
 *
 *  Al abrir, la imagen se ve ENTERA y centrada (ajustada a la pantalla, nunca recortada ni agrandada:
 *  una foto pequeña se queda a su tamaño real). El zoom es relativo a ese ajuste: 1 = ajustada.
 *  La barra de arriba deja libre el hueco de los botones de Windows de la app de escritorio
 *  (Window Controls Overlay: --wco / --wco-alto, que se miden aquí mismo y, si no, salen de env()).
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { copiarImagen, descargar, peso, vibrar } from '../util';
import { IcAmpliar, IcBack, IcChevron, IcCopy, IcDown, IcGlobe, IcMas, IcMenos, IcX, Mark } from './Icons';
import { Previsualizacion } from './Previsualizacion';
import { CodeBlock } from './Markdown';
import { EV_VISOR, urlEnPestana, type Cosa } from './visorApi';
import { useCapa } from '../atras';
import { vistaDe } from '../formatos/tipos';
import { toast } from '../toast';

export interface ImagenVisor { url: string; name: string }

/** Todas las imágenes que se ven ahora mismo en el chat, en orden, para poder pasar de una a otra.
 *  Si una tiene versión grande (`data-grande`), el visor abre esa; si no, la misma URL ya firmada. */
function galeriaDelChat(): ImagenVisor[] {
  const out: ImagenVisor[] = [];
  const vistas = new Set<string>();
  for (const el of Array.from(document.querySelectorAll<HTMLImageElement>('img[data-visor]'))) {
    const url = el.dataset.grande || el.getAttribute('src') || '';
    if (!url || vistas.has(url)) continue;
    vistas.add(url);
    out.push({ url, name: el.getAttribute('alt') || 'Imagen' });
  }
  return out;
}

/* ---------------- Imagen con zoom ---------------- */

interface Vista { z: number; x: number; y: number; suave: boolean }
const AJUSTADA: Vista = { z: 1, x: 0, y: 0, suave: false };
const limita = (n: number, a: number, b: number) => Math.min(b, Math.max(a, n));

/** Lo que la barra necesita saber de la imagen que se está viendo. */
export interface EstadoImagen { pct: number; ajustada: boolean; ancho: number; alto: number }
/** Mando a distancia de la imagen para los botones de la barra. */
export interface MandoZoom { zoom: (factor: number) => void; ajustar: () => void }

function VistaImagen({ img, hayVarias, onPasar, onCerrar, mando, onEstado }: {
  img: ImagenVisor; hayVarias: boolean; onPasar: (d: number) => void; onCerrar: () => void;
  mando: React.MutableRefObject<MandoZoom | null>; onEstado: (e: EstadoImagen | null) => void;
}) {
  const [v, setV] = useState<Vista>(AJUSTADA);
  const [lista, setLista] = useState(false);
  const [tarda, setTarda] = useState(false);
  const [rota, setRota] = useState(false);
  const caja = useRef<HTMLDivElement>(null);
  const foto = useRef<HTMLImageElement>(null);
  const ref = useRef<Vista>(v);
  ref.current = v;
  /** tamaño con el que se pinta ajustada (sin zoom) y tamaño real del archivo */
  const base = useRef({ w: 0, h: 0, natW: 0, natH: 0 });

  const avisar = useCallback((z: number) => {
    const b = base.current;
    if (!b.natW) return onEstado(null);
    onEstado({ pct: Math.max(1, Math.round((b.w / b.natW) * z * 100)), ajustada: z <= 1.001, ancho: b.natW, alto: b.natH });
  }, [onEstado]);

  const medir = useCallback(() => {
    const el = foto.current;
    if (!el?.naturalWidth) return;
    const o = orig.current;
    base.current = { w: el.offsetWidth, h: el.offsetHeight, natW: o.w || el.naturalWidth, natH: o.h || el.naturalHeight };
    avisar(ref.current.z);
  }, [avisar]);

  /* Fotos enormes (p. ej. 5850×6248): el navegador las reduce 8-10 veces de golpe con poca calidad y el texto sale
   * con dientes («pixelada»). Al cargar el original se hace UNA copia reducida de alta calidad al tamaño de pantalla
   * (×2 para poder ampliar algo) y se pinta esa; si se amplía más de lo que da la copia, se vuelve al original. */
  const orig = useRef({ w: 0, h: 0 });
  const [previa, setPrevia] = useState<{ url: string; w: number } | null>(null);
  const hacerPrevia = useCallback(async (el: HTMLImageElement) => {
    const dpr = window.devicePixelRatio || 1;
    const fitW = el.offsetWidth, natW = el.naturalWidth, natH = el.naturalHeight;
    if (!fitW || natW < fitW * dpr * 2.5) return;                 // no hace falta: la reducción es pequeña
    const w = Math.round(Math.min(natW, fitW * dpr * 2)), h = Math.round(natH * (w / natW));
    try {
      let bmp: ImageBitmap | HTMLCanvasElement;
      try {
        bmp = await createImageBitmap(el, { resizeWidth: w, resizeHeight: h, resizeQuality: 'high' });
      } catch {
        // sin createImageBitmap con resize: reducir a mitades (cada paso con buena calidad)
        let cw = natW, ch = natH, src: CanvasImageSource = el;
        let c = document.createElement('canvas');
        while (cw / 2 >= w) {
          const n = document.createElement('canvas'); n.width = Math.round(cw / 2); n.height = Math.round(ch / 2);
          const g = n.getContext('2d')!; g.imageSmoothingQuality = 'high'; g.drawImage(src, 0, 0, n.width, n.height);
          src = n; c = n; cw = n.width; ch = n.height;
        }
        const f = document.createElement('canvas'); f.width = w; f.height = h;
        const g = f.getContext('2d')!; g.imageSmoothingQuality = 'high'; g.drawImage(src, 0, 0, w, h); c = f;
        bmp = c;
      }
      const cv = document.createElement('canvas'); cv.width = w; cv.height = h;
      const g = cv.getContext('2d')!; g.imageSmoothingQuality = 'high'; g.drawImage(bmp, 0, 0, w, h);
      if ('close' in bmp) bmp.close();
      const blob = await new Promise<Blob | null>((ok) => cv.toBlob(ok, 'image/png'));
      if (blob && foto.current === el) setPrevia({ url: URL.createObjectURL(blob), w });
    } catch { /* se queda el original */ }
  }, []);
  /* Color del cursor según el fondo: un mapa pequeño (≤96 px de ancho) de la foto para saber si bajo el ratón es claro
   * u oscuro. Fuera de la foto (fondo oscuro del visor) va el cursor claro. */
  const mapa = useRef<{ w: number; h: number; d: Uint8ClampedArray } | null>(null);
  const [cursorClaro, setCursorClaro] = useState(true);
  const hacerMapa = useCallback((el: HTMLImageElement) => {
    try {
      const w = Math.min(96, el.naturalWidth), h = Math.max(1, Math.round(el.naturalHeight * (w / el.naturalWidth)));
      const c = document.createElement('canvas'); c.width = w; c.height = h;
      const g = c.getContext('2d', { willReadFrequently: true })!; g.drawImage(el, 0, 0, w, h);
      mapa.current = { w, h, d: g.getImageData(0, 0, w, h).data };
    } catch { mapa.current = null; }
  }, []);
  const colorCursor = useCallback((x: number, y: number) => {
    const el = foto.current, m = mapa.current;
    let claro = true;
    if (el && m) {
      const r = el.getBoundingClientRect();
      if (x >= r.left && x < r.right && y >= r.top && y < r.bottom) {
        const px = Math.min(m.w - 1, Math.floor(((x - r.left) / r.width) * m.w)), py = Math.min(m.h - 1, Math.floor(((y - r.top) / r.height) * m.h));
        const i = (py * m.w + px) * 4, a = m.d[i + 3] / 255;
        // transparente = se ve el fondo oscuro del visor
        const lum = a * (0.2126 * m.d[i] + 0.7152 * m.d[i + 1] + 0.0722 * m.d[i + 2]) / 255;
        claro = lum < 0.55;
      }
    }
    setCursorClaro((c) => (c === claro ? c : claro));
  }, []);
  // con zoom, si la copia ya no da para más nitidez, se pinta el original
  const usarOriginal = !previa || v.z * base.current.w * (window.devicePixelRatio || 1) > previa.w * 1.05;
  useEffect(() => () => { if (previa) URL.revokeObjectURL(previa.url); }, [previa]);

  /** zoom máximo: el doble del tamaño real, y nunca menos de 4 aumentos (fotos pequeñas) */
  const zTope = useCallback(() => {
    const b = base.current;
    const cien = b.w ? b.natW / b.w : 1;
    return limita(Math.max(cien * 2, 4), 2, 16);
  }, []);

  /** la imagen ampliada no se despega de la pantalla: solo se mueve lo que sobra por cada lado */
  const dentro = useCallback((z: number, x: number, y: number) => {
    const r = caja.current?.getBoundingClientRect();
    const b = base.current;
    if (!r || !b.w) return { x: 0, y: 0 };
    const mx = Math.max(0, (b.w * z - r.width) / 2), my = Math.max(0, (b.h * z - r.height) / 2);
    return { x: limita(x, -mx, mx), y: limita(y, -my, my) };
  }, []);

  /** zoom manteniendo fijo el punto (cx, cy) de la pantalla */
  const zoomEn = useCallback((nueva: number, cx: number, cy: number, suave = false) => {
    const r = caja.current?.getBoundingClientRect();
    if (!r) return;
    setV((p) => {
      const z = limita(nueva, 1, zTope());
      if (Math.abs(z - p.z) < 0.001) return p;
      if (z === 1) return { ...AJUSTADA, suave };
      const px = cx - r.left - r.width / 2, py = cy - r.top - r.height / 2;
      const k = z / p.z;
      return { z, ...dentro(z, px - (px - p.x) * k, py - (py - p.y) * k), suave };
    });
  }, [dentro, zTope]);

  /** doble clic / doble toque: de ajustada a tamaño real (o 2 aumentos si ya cabía entera) y vuelta */
  const alternar = useCallback((cx: number, cy: number) => {
    const b = base.current;
    if (ref.current.z > 1.05) { setV({ ...AJUSTADA, suave: true }); return; }
    const cien = b.w ? b.natW / b.w : 1;
    zoomEn(cien > 1.05 ? cien : 2, cx, cy, true);
  }, [zoomEn]);

  // mando de la barra (botones − / % / + / ajustar)
  mando.current = {
    zoom: (f) => {
      const r = caja.current?.getBoundingClientRect();
      if (r) zoomEn(ref.current.z * f, r.left + r.width / 2, r.top + r.height / 2, true);
    },
    ajustar: () => setV({ ...AJUSTADA, suave: true }),
  };

  // imagen nueva: se empieza siempre ajustada y sin zoom
  useEffect(() => {
    setV(AJUSTADA); setLista(false); setTarda(false); setRota(false); setPrevia(null);
    base.current = { w: 0, h: 0, natW: 0, natH: 0 }; orig.current = { w: 0, h: 0 }; mapa.current = null;
    onEstado(null);
    const t = setTimeout(() => setTarda(true), 180);        // la rueda de carga solo si de verdad tarda
    return () => clearTimeout(t);
  }, [img.url, onEstado]);

  useEffect(() => { avisar(v.z); }, [v.z, avisar]);

  // al cambiar el tamaño de la ventana se vuelve a medir (y el zoom se recoloca dentro)
  useEffect(() => {
    const el = caja.current;
    if (!el) return;
    const ro = new ResizeObserver(() => { medir(); setV((p) => (p.z === 1 ? p : { ...p, ...dentro(p.z, p.x, p.y) })); });
    ro.observe(el);
    return () => ro.disconnect();
  }, [medir, dentro]);

  // React escucha «wheel» en modo pasivo (no deja preventDefault): aquí hace falta uno nativo
  useEffect(() => {
    const el = caja.current;
    if (!el) return;
    const f = (ev: WheelEvent) => {
      ev.preventDefault();
      // como mucho ×1,25 por evento: Ctrl+rueda de un ratón (deltaY ≈ 100 con la fórmula del pellizco) daba ×2,5 de golpe
      const paso = limita(Math.exp(-ev.deltaY * (ev.deltaMode === 1 ? 0.06 : ev.ctrlKey ? 1 / 110 : 1 / 420)), 0.8, 1.25);
      zoomEn(ref.current.z * paso, ev.clientX, ev.clientY);
    };
    el.addEventListener('wheel', f, { passive: false });
    return () => el.removeEventListener('wheel', f);
  }, [zoomEn]);

  const punteros = useRef(new Map<number, { x: number; y: number }>());
  const pellizco = useRef<{ d: number; z: number; cx: number; cy: number; x: number; y: number } | null>(null);
  const arrastre = useRef<{ x: number; y: number; movido: boolean; enFoto: boolean } | null>(null);
  const ultimoToque = useRef(0);
  const tipoPuntero = useRef('mouse');

  const onDown = (ev: React.PointerEvent) => {
    // las flechas son botones normales: si el lienzo capturase el puntero, su clic acabaría en el lienzo (y cerraría)
    if ((ev.target as HTMLElement).closest('button')) return;
    tipoPuntero.current = ev.pointerType;
    (ev.currentTarget as HTMLElement).setPointerCapture(ev.pointerId);
    punteros.current.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
    if (punteros.current.size === 2) {
      const [a, b] = [...punteros.current.values()];
      pellizco.current = { d: Math.hypot(a.x - b.x, a.y - b.y) || 1, z: ref.current.z, cx: (a.x + b.x) / 2, cy: (a.y + b.y) / 2, x: ref.current.x, y: ref.current.y };
      arrastre.current = null;
    } else if (punteros.current.size === 1) {
      // se apunta aquí si se pulsó sobre la foto: con el puntero capturado, el pointerup llega siempre al lienzo
      arrastre.current = { x: ev.clientX, y: ev.clientY, movido: false, enFoto: !!(ev.target as HTMLElement).closest('img') };
      pellizco.current = null;
    }
  };

  const onMove = (ev: React.PointerEvent) => {
    if (ev.pointerType === 'mouse') colorCursor(ev.clientX, ev.clientY);
    if (!punteros.current.has(ev.pointerId)) return;
    punteros.current.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
    const g = pellizco.current;
    if (punteros.current.size >= 2 && g) {
      const [a, b] = [...punteros.current.values()];
      const r = caja.current?.getBoundingClientRect();
      if (!r) return;
      const z = limita(g.z * ((Math.hypot(a.x - b.x, a.y - b.y) || 1) / g.d), 1, zTope());
      const px = g.cx - r.left - r.width / 2, py = g.cy - r.top - r.height / 2;
      const k = z / g.z;
      setV({ z, ...dentro(z, px - (px - g.x) * k, py - (py - g.y) * k), suave: false });
      return;
    }
    const a = arrastre.current;
    if (!a) return;
    const dx = ev.clientX - a.x, dy = ev.clientY - a.y;
    if (Math.hypot(dx, dy) > 6) a.movido = true;
    if (ref.current.z > 1) {
      a.x = ev.clientX; a.y = ev.clientY;
      setV((p) => ({ ...p, ...dentro(p.z, p.x + dx, p.y + dy), suave: false }));
    } else if (caja.current) {
      // sin zoom, arrastrar es pasar de imagen (o tirar hacia abajo para cerrar)
      caja.current.style.setProperty('--desliz', `${dx}px`);
      caja.current.style.setProperty('--bajada', `${Math.max(0, dy)}px`);
    }
  };

  const onUp = (ev: React.PointerEvent) => {
    punteros.current.delete(ev.pointerId);
    if (punteros.current.size < 2) pellizco.current = null;
    caja.current?.style.removeProperty('--desliz');
    caja.current?.style.removeProperty('--bajada');
    const a = arrastre.current;
    arrastre.current = null;
    if (!a) return;
    const dx = ev.clientX - a.x, dy = ev.clientY - a.y;
    if (ref.current.z === 1 && a.movido) {
      if (hayVarias && Math.abs(dx) > 70 && Math.abs(dx) > Math.abs(dy)) { vibrar(); onPasar(dx < 0 ? 1 : -1); return; }
      if (dy > 110 && Math.abs(dy) > Math.abs(dx)) { onCerrar(); return; }
    }
    if (a.movido) return;
    // tocar fuera de la imagen cierra; dos toques seguidos encima de ella hacen zoom
    if (!a.enFoto) { if (ref.current.z === 1) onCerrar(); return; }
    if (ev.pointerType === 'mouse') return;                       // en el ratón el zoom lo lleva onDoubleClick
    const ahora = Date.now();
    if (ahora - ultimoToque.current < 320) { ultimoToque.current = 0; alternar(ev.clientX, ev.clientY); }
    else ultimoToque.current = ahora;
  };

  return (
    <div
      className={`visor-lienzo ${v.z > 1 ? 'is-zoom' : ''} ${cursorClaro ? 'cur-claro' : ''}`}
      ref={caja}
      onPointerDown={onDown}
      onPointerMove={onMove}
      onPointerUp={onUp}
      onPointerCancel={onUp}
      // con el dedo el doble toque ya lo lleva onUp (Chrome también manda dblclick: se haría dos veces y no cambiaría nada)
      onDoubleClick={(e) => { if (tipoPuntero.current === 'mouse' && !(e.target as HTMLElement).closest('button')) alternar(e.clientX, e.clientY); }}
    >
      {!lista && !rota && tarda && <div className="visor-cargando"><Mark size={30} spin /></div>}
      {rota ? (
        <div className="visor-roto">
          <p>No se ha podido abrir «{img.name}».</p>
          <button type="button" className="btn btn-primary" onClick={() => descargar(img.url, img.name)}><IcDown size={16} /> Descargar</button>
        </div>
      ) : (
        <img
          key={img.url}
          ref={foto}
          className={`visor-foto ${lista ? 'is-lista' : ''}`}
          src={usarOriginal ? img.url : previa!.url}
          alt={img.name}
          draggable={false}
          decoding="async"
          onLoad={(e) => {
            const el = e.currentTarget;
            if (el.currentSrc === img.url || el.src === img.url || !orig.current.w) {
              if (!orig.current.w) orig.current = { w: el.naturalWidth, h: el.naturalHeight };
            }
            setLista(true); medir(); if (!mapa.current) hacerMapa(el);
            if (!previa && el.naturalWidth === orig.current.w) void hacerPrevia(el);
          }}
          onError={() => setRota(true)}
          style={{
            // translate 2D y sin will-change: con una capa 3D la gráfica reduce/amplía la foto ya rasterizada y se ve pixelada;
            // así el navegador la vuelve a dibujar a calidad completa en cada tamaño
            transform: `translate(calc(${v.x}px + var(--desliz, 0px)), calc(${v.y}px + var(--bajada, 0px))) scale(${v.z})`,
            transition: v.suave ? 'transform 0.22s var(--ease)' : 'none',
          }}
        />
      )}
      {hayVarias && (
        <>
          <button type="button" className="visor-nav izq" aria-label="Imagen anterior" title="Anterior (←)" onClick={(e) => { e.stopPropagation(); onPasar(-1); }}><IcBack size={24} /></button>
          <button type="button" className="visor-nav der" aria-label="Imagen siguiente" title="Siguiente (→)" onClick={(e) => { e.stopPropagation(); onPasar(1); }}><IcChevron size={24} /></button>
        </>
      )}
    </div>
  );
}

/* ---------------- Visor ---------------- */

/** Un adjunto de imagen abierto desde su chip es una FOTO, no un documento: se ve con zoom y galería. */
const esFoto = (c: Cosa) => c.k === 'img' || (c.k === 'doc' && vistaDe(c.name, c.mime) === 'imagen');

export function Visor() {
  const [cosa, setCosa] = useState<Cosa | null>(null);
  const [galeria, setGaleria] = useState<ImagenVisor[]>([]);
  const [i, setI] = useState(0);
  const [est, setEst] = useState<EstadoImagen | null>(null);
  const [copiando, setCopiando] = useState(false);
  const mando = useRef<MandoZoom | null>(null);
  const raiz = useRef<HTMLDivElement>(null);

  const cerrar = useCallback(() => setCosa(null), []);
  // el «atrás» del móvil cierra el visor antes que nada (es lo último que se ha abierto); ver atras.ts
  useCapa(!!cosa, cerrar);

  useEffect(() => {
    const abrir = (e: Event) => {
      const c = (e as CustomEvent<Cosa>).detail;
      if (esFoto(c) && (c.k === 'img' || c.k === 'doc')) {
        const g = galeriaDelChat();
        const n = g.findIndex((x) => x.url === c.url);
        setGaleria(n >= 0 ? g : [{ url: c.url, name: c.name }]);
        setI(n >= 0 ? n : 0);
      } else setGaleria([]);
      setEst(null);
      setCosa(c);
    };
    window.addEventListener(EV_VISOR, abrir);
    return () => window.removeEventListener(EV_VISOR, abrir);
  }, []);

  const pasar = useCallback((d: number) => setI((n) => (galeria.length ? (n + d + galeria.length) % galeria.length : 0)), [galeria.length]);

  const foto = cosa && esFoto(cosa) ? galeria[i] ?? { url: (cosa as { url: string }).url, name: cosa.name } : null;

  // las vecinas se van trayendo en segundo plano: al pasar ya están pintadas
  useEffect(() => {
    if (!foto || galeria.length < 2) return;
    for (const d of [1, -1]) {
      const v = galeria[(i + d + galeria.length) % galeria.length];
      if (v && v.url !== foto.url) { const im = new Image(); im.decoding = 'async'; im.src = v.url; }
    }
  }, [i, galeria, foto]);

  useEffect(() => {
    if (!cosa) return;
    const k = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.stopPropagation(); cerrar(); return; }
      if (!foto) return;
      if (e.key === 'ArrowLeft') pasar(-1);
      else if (e.key === 'ArrowRight') pasar(1);
      else if (e.key === '+' || e.key === '=') mando.current?.zoom(1.4);
      else if (e.key === '-') mando.current?.zoom(1 / 1.4);
      else if (e.key === '0') mando.current?.ajustar();
    };
    window.addEventListener('keydown', k, true);
    document.documentElement.classList.add('con-visor');
    return () => { window.removeEventListener('keydown', k, true); document.documentElement.classList.remove('con-visor'); };
  }, [cosa, cerrar, pasar, foto]);

  // app de Windows: los botones de minimizar/maximizar/cerrar van flotando sobre la web (Window Controls
  // Overlay). Se mide el hueco que ocupan para que la barra del visor no se meta debajo.
  useEffect(() => {
    const w = (navigator as unknown as { windowControlsOverlay?: { visible: boolean; getTitlebarAreaRect(): DOMRect; addEventListener(t: string, f: () => void): void; removeEventListener(t: string, f: () => void): void } }).windowControlsOverlay;
    if (!w) return;
    const poner = () => {
      const el = raiz.current;
      if (!el) return;
      const r = w.visible ? w.getTitlebarAreaRect() : null;
      if (r && r.height) {
        el.style.setProperty('--wco', `${Math.max(0, Math.round(window.innerWidth - r.x - r.width))}px`);
        el.style.setProperty('--wco-alto', `${Math.round(r.height)}px`);
      } else { el.style.removeProperty('--wco'); el.style.removeProperty('--wco-alto'); }
    };
    poner();
    w.addEventListener('geometrychange', poner);
    return () => w.removeEventListener('geometrychange', poner);
  }, [cosa]);

  // entrada suave
  const [visible, setVisible] = useState(false);
  useLayoutEffect(() => {
    if (!cosa) { setVisible(false); return; }
    const r = requestAnimationFrame(() => setVisible(true));
    return () => cancelAnimationFrame(r);
  }, [cosa]);

  if (!cosa) return null;
  const nombre = foto ? foto.name : cosa.name;
  const url = foto ? foto.url : cosa.k === 'doc' ? cosa.url : '';
  const descargable = !!url;
  const copiable = !!foto && !!(window as unknown as { ClipboardItem?: unknown }).ClipboardItem && !!navigator.clipboard?.write;

  const copiar = async () => {
    setCopiando(true);
    const ok = await copiarImagen(url);
    setCopiando(false);
    toast(ok ? 'Imagen copiada' : 'Este navegador no deja copiar la imagen');
  };

  const meta = [
    galeria.length > 1 && foto ? `${i + 1} / ${galeria.length}` : '',
    est ? `${est.ancho} × ${est.alto}` : '',
    cosa.k === 'doc' && cosa.size != null ? peso(cosa.size) : '',
  ].filter(Boolean).join(' · ');

  return (
    <div ref={raiz} className={`visor ${foto ? 'visor--img' : 'visor--doc'} ${visible ? 'is-visible' : ''}`} role="dialog" aria-modal="true" aria-label={nombre}>
      <div className="visor-barra">
        <div className="visor-ident">
          <div className="visor-nombre" title={nombre}>{nombre}</div>
          {meta && <div className="visor-meta">{meta}</div>}
        </div>
        <div className="visor-acciones">
          {foto && (
            <div className="visor-zoom solo-pc" role="group" aria-label="Zoom">
              <button type="button" aria-label="Alejar" title="Alejar (−)" disabled={!!est?.ajustada} onClick={() => mando.current?.zoom(1 / 1.4)}><IcMenos size={16} /></button>
              <button type="button" className="visor-pct" title="Ajustar a la pantalla (0)" aria-label="Ajustar a la pantalla" onClick={() => mando.current?.ajustar()}>{est ? `${est.pct}%` : '—'}</button>
              <button type="button" aria-label="Acercar" title="Acercar (+)" onClick={() => mando.current?.zoom(1.4)}><IcMas size={16} /></button>
            </div>
          )}
          {foto && (
            <button type="button" className="visor-btn solo-pc" aria-label="Ajustar a la pantalla" title="Ajustar a la pantalla (0)" disabled={!!est?.ajustada} onClick={() => mando.current?.ajustar()}><IcAmpliar size={18} /></button>
          )}
          {copiable && (
            <button type="button" className="visor-btn solo-pc" aria-label="Copiar imagen" title="Copiar imagen" disabled={copiando} onClick={() => void copiar()}>{copiando ? <Mark size={18} spin /> : <IcCopy size={18} />}</button>
          )}
          {descargable && (
            <button type="button" className="visor-btn solo-pc" aria-label="Abrir en el navegador" title="Abrir en el navegador" onClick={() => window.open((cosa.k === 'doc' && urlEnPestana(url, cosa.name)) || url, '_blank', 'noreferrer')}><IcGlobe size={18} /></button>
          )}
          {descargable && (
            <button type="button" className="visor-btn visor-descargar" aria-label="Descargar" title={`Descargar «${nombre}»`} onClick={() => descargar(url, nombre)}><IcDown size={18} /><span>Descargar</span></button>
          )}
          <button type="button" className="visor-btn visor-cerrar" aria-label="Cerrar" title="Cerrar (Esc)" onClick={cerrar}><IcX size={19} /></button>
        </div>
      </div>
      {foto ? (
        <VistaImagen img={foto} hayVarias={galeria.length > 1} onPasar={pasar} onCerrar={cerrar} mando={mando} onEstado={setEst} />
      ) : (
        <div className="visor-panel" onPointerDown={(e) => { if (e.target === e.currentTarget) cerrar(); }}>
          <div className="visor-hoja">
            {cosa.k === 'doc' && <Previsualizacion url={cosa.url} name={cosa.name} mime={cosa.mime} size={cosa.size} />}
            {cosa.k === 'codigo' && <CodeBlock code={cosa.code} lang={cosa.lang} ampliable={false} />}
            {cosa.k === 'nodo' && cosa.nodo}
          </div>
        </div>
      )}
    </div>
  );
}
