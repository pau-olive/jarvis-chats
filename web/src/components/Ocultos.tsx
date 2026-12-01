// Chats ocultos: no salen en la lista ni en el buscador. Se ven:
//  - en el móvil, arrastrando la lista hacia abajo con fuerza cuando ya está arriba del todo y soltando;
//  - en el ordenador, girando la rueda hacia arriba con insistencia estando arriba del todo;
// y poniendo la contraseña de ocultos (distinta de la de la app; server/src/ocultos.ts).
import { useEffect, useRef, useState, type RefObject } from 'react';
import { api } from '../api';
import { useStore } from '../store';
import { toast } from '../toast';
import { vibrar } from '../util';
import { IcLock } from './Icons';
import { Sheet } from './Sheet';

/** px que hay que arrastrar (con el dedo) por encima del principio de la lista */
const UMBRAL = 170;
/** rueda hacia arriba acumulada estando ya arriba (≈ 12-15 «clics» de rueda) */
const UMBRAL_RUEDA = 1400;

/** Gesto de «subir mucho»: devuelve 0..1 mientras se arrastra (para el indicador) y llama a `activar` al soltar pasado el umbral. */
export function useGestoOcultos(scroller: RefObject<HTMLDivElement | null>, activar: () => void, activo: boolean): number {
  const [progreso, setProgreso] = useState(0);
  const ref = useRef(activar);
  ref.current = activar;

  useEffect(() => {
    const el = scroller.current;
    if (!el || !activo) return;
    let y0: number | null = null;
    let dy = 0;
    let avisado = false;
    let rueda = 0;
    let ruedaT: ReturnType<typeof setTimeout> | undefined;

    const inicio = (e: TouchEvent) => {
      if (e.touches.length !== 1 || el.scrollTop > 0) { y0 = null; return; }
      y0 = e.touches[0].clientY; dy = 0; avisado = false;
    };
    const mover = (e: TouchEvent) => {
      if (y0 == null) return;
      if (el.scrollTop > 0) { y0 = null; setProgreso(0); return; }
      dy = e.touches[0].clientY - y0;
      if (dy <= 0) { setProgreso(0); return; }
      const p = Math.min(1, dy / UMBRAL);
      setProgreso(p);
      if (p >= 1 && !avisado) { avisado = true; vibrar(12); }
    };
    const fin = () => {
      if (y0 != null && dy >= UMBRAL) ref.current();
      y0 = null; dy = 0; setProgreso(0);
    };
    const wheel = (e: WheelEvent) => {
      if (el.scrollTop > 0 || e.deltaY >= 0) { rueda = 0; return; }
      // deltaMode 1 = líneas (Firefox): pasarlo a px
      rueda += -e.deltaY * (e.deltaMode === 1 ? 40 : 1);
      clearTimeout(ruedaT);
      ruedaT = setTimeout(() => { rueda = 0; }, 700);
      if (rueda >= UMBRAL_RUEDA) { rueda = 0; ref.current(); }
    };
    el.addEventListener('touchstart', inicio, { passive: true });
    el.addEventListener('touchmove', mover, { passive: true });
    el.addEventListener('touchend', fin);
    el.addEventListener('touchcancel', fin);
    el.addEventListener('wheel', wheel, { passive: true });
    return () => {
      el.removeEventListener('touchstart', inicio);
      el.removeEventListener('touchmove', mover);
      el.removeEventListener('touchend', fin);
      el.removeEventListener('touchcancel', fin);
      el.removeEventListener('wheel', wheel);
      clearTimeout(ruedaT);
    };
  }, [scroller, activo]);

  return progreso;
}

/** Indicador discreto arriba de la lista mientras se arrastra (solo aparece pasada la mitad del recorrido). */
export function IndicadorOcultos({ p }: { p: number }) {
  if (p < 0.35) return null;
  const listo = p >= 1;
  return (
    <div className={`ocultos-tirador ${listo ? 'is-listo' : ''}`} style={{ height: Math.round(24 + 30 * p), opacity: Math.min(1, (p - 0.35) / 0.4) }} aria-hidden>
      <IcLock size={16} />
      {listo && <span>Suelta</span>}
    </div>
  );
}

export type ModoClave = 'abrir' | 'crear' | 'cambiar';

/** Hoja para poner, crear o cambiar la contraseña de ocultos. Al acertar guarda la llave en el store. */
export function ClaveOcultos({ modo, onClose, onAbierto }: { modo: ModoClave | null; onClose: () => void; onAbierto?: (llave: string) => void }) {
  const [pw, setPw] = useState('');
  const [pw2, setPw2] = useState('');
  const [error, setError] = useState('');
  const [enviando, setEnviando] = useState(false);

  useEffect(() => { if (modo) { setPw(''); setPw2(''); setError(''); setEnviando(false); } }, [modo]);

  const enviar = async () => {
    if (!modo || enviando) return;
    setError('');
    if ((modo === 'crear' ? pw : modo === 'cambiar' ? pw2 : 'xxxx').length < 4) { setError('Mínimo 4 caracteres'); return; }
    if (modo === 'crear' && pw !== pw2) { setError('Las dos contraseñas no coinciden'); return; }
    setEnviando(true);
    try {
      if (modo === 'cambiar') {
        await api.ocultos.cambiar(pw, pw2);
        useStore.getState().setLlaveOcultos(null);
        onClose();
        toast('Contraseña de ocultos cambiada');
        return;
      }
      const r = modo === 'crear' ? await api.ocultos.crear(pw) : await api.ocultos.abrir(pw);
      vibrar(10);
      useStore.getState().setLlaveOcultos(r.llave);
      onAbierto?.(r.llave);
      onClose();
    } catch (e) {
      setError((e as Error).message);
      setPw(modo === 'crear' ? pw : '');
    } finally {
      setEnviando(false);
    }
  };

  const titulo = modo === 'crear' ? 'Contraseña para los ocultos' : modo === 'cambiar' ? 'Cambiar contraseña de ocultos' : 'Chats ocultos';
  return (
    <Sheet open={!!modo} onClose={onClose} title={titulo}>
      <form className="rename ocultos-form" onSubmit={(e) => { e.preventDefault(); void enviar(); }}>
        {modo === 'crear' && (
          <div className="uso-note">
            Los chats ocultos no salen en la lista ni en el buscador. Para verlos, desliza la lista hacia abajo con fuerza
            estando arriba del todo (en el ordenador, rueda hacia arriba varias veces) y pon esta contraseña.
          </div>
        )}
        <input
          className="field" type="password" value={pw} onChange={(e) => setPw(e.target.value)} autoFocus
          placeholder={modo === 'cambiar' ? 'Contraseña actual' : 'Contraseña'} aria-label="Contraseña"
          autoComplete={modo === 'crear' ? 'new-password' : 'current-password'} maxLength={200}
        />
        {modo !== 'abrir' && (
          <input
            className="field" type="password" value={pw2} onChange={(e) => setPw2(e.target.value)}
            placeholder={modo === 'crear' ? 'Repítela' : 'Contraseña nueva'} aria-label={modo === 'crear' ? 'Repite la contraseña' : 'Contraseña nueva'}
            autoComplete="new-password" maxLength={200}
          />
        )}
        {error && <div className="ocultos-error">{error}</div>}
        <button type="submit" className="btn btn-primary btn-block" disabled={enviando || !pw}>
          {enviando ? 'Comprobando…' : modo === 'crear' ? 'Guardar contraseña' : modo === 'cambiar' ? 'Cambiar' : 'Ver ocultos'}
        </button>
      </form>
    </Sheet>
  );
}
