/** Ancho de la barra lateral de chats en escritorio: se cambia ARRASTRANDO su borde derecho (19/11/2026,
 *  Pau: «con la barrita con el cursor encima … alargarlo o contraerlo»). Doble clic: ancho normal.
 *  Se recuerda en este dispositivo. */
import { useCallback, useState } from 'react';
import type React from 'react';

const CLAVE = 'jc-lateral-ancho';
export const ANCHO_NORMAL = 316;
const MIN = 260;
const MAX = 560;
const limitar = (n: number) => Math.round(Math.min(MAX, Math.max(MIN, n)));
const leer = () => { try { const n = Number(localStorage.getItem(CLAVE)); return n ? limitar(n) : ANCHO_NORMAL; } catch { return ANCHO_NORMAL; } };

export function useAnchoLateral() {
  const [ancho, setAncho] = useState(leer);
  const [arrastrando, setArrastrando] = useState(false);
  const guardar = (n: number) => { try { localStorage.setItem(CLAVE, String(n)); } catch { /* */ } };

  const empezar = useCallback((e: React.PointerEvent<HTMLElement>) => {
    const lateral = e.currentTarget.parentElement;
    if (!lateral) return;
    e.preventDefault();
    const izq = lateral.getBoundingClientRect().left;
    let ultimo = lateral.getBoundingClientRect().width;
    setArrastrando(true);
    document.documentElement.classList.add('arrastrando-lateral');
    const mover = (ev: PointerEvent) => { ultimo = limitar(ev.clientX - izq); setAncho(ultimo); };
    const soltar = () => {
      setArrastrando(false);
      document.documentElement.classList.remove('arrastrando-lateral');
      window.removeEventListener('pointermove', mover);
      window.removeEventListener('pointerup', soltar);
      guardar(ultimo);
    };
    window.addEventListener('pointermove', mover);
    window.addEventListener('pointerup', soltar);
  }, []);

  const normal = useCallback(() => { setAncho(ANCHO_NORMAL); guardar(ANCHO_NORMAL); }, []);
  return { ancho, arrastrando, empezar, normal };
}
