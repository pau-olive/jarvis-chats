import { useEffect, useState } from 'react';
import { api, auth, type UsageInfo } from '../api';
import { API_BASE, RUTA_DESCARGAS } from '../config';
import { useStore } from '../store';
import { Sheet } from './Sheet';
import { AgentIcon } from './Icons';
import { Ic } from './Ic';
import { UsoChips, porcentaje, sinCupo5h, vuelveA } from './Uso';
import { MovilAjustes } from './MovilAjustes';
import { Dispositivos } from './Dispositivos';
import { useCapa } from '../atras';
import './uso.css';

type Apartado = 'uso' | 'app' | 'avisos' | 'movil' | 'dispositivos' | 'sesion';
const APARTADOS: { k: Apartado; t: string; d: string; col: string; soloApk?: boolean }[] = [
  { k: 'uso', t: 'Uso de Claude', d: 'Cupo de 5 h y semanal de cada cuenta', col: '#3fb0c4' },
  { k: 'dispositivos', t: 'Dispositivos y sesiones', d: 'Lo que controla Jarvis, quién tiene sesión y enrolar un PC', col: '#c4673f' },
  { k: 'avisos', t: 'Avisos en el móvil', d: 'Cuándo suena el móvil al terminar una IA', col: '#d9a13b' },
  { k: 'movil', t: 'Este móvil para tus IAs', d: 'Conexión y permisos del móvil', col: '#5a9e5a', soloApk: true },
  { k: 'app', t: 'La app', d: 'Versión y actualizaciones', col: '#6f7bd1' },
  { k: 'sesion', t: 'Cerrar sesión', d: 'Salir en este dispositivo', col: '#d9534f' },
];
const esApk = () => !!(window as unknown as { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor?.isNativePlatform?.();

declare const __JC_BUILD__: string;

type Cap = { isNativePlatform?: () => boolean; PluginHeaders?: { name: string }[]; nativePromise?: <T>(p: string, m: string, o?: Record<string, unknown>) => Promise<T> };
type Estado = { versionCode: number; versionName: string };
const cap = (): Cap | null => {
  const c = (window as unknown as { Capacitor?: Cap }).Capacitor;
  return c?.isNativePlatform?.() && c.nativePromise && c.PluginHeaders?.some((h) => h.name === 'Actualizador') ? c : null;
};
const llamar = <T,>(c: Cap, m: string, o?: Record<string, unknown>) => c.nativePromise!<T>('Actualizador', m, o);

function cuando(ms: number): string {
  const d = ms - Date.now();
  if (!ms || d <= 0) return 'ahora';
  const m = Math.round(d / 60000);
  if (m < 60) return `en ${m} min`;
  if (m < 1440) return `en ${Math.floor(m / 60)} h ${m % 60} min`;
  return new Date(ms).toLocaleString('es-ES', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
}

/** «Se renueva en 42 min (a las 14:10)» o «Se renueva el lun 17 a las 14:00» (hora de España). */
function renueva(ms: number): string {
  const falta = vuelveA(ms).replace('vuelve ', '');
  return ms - Date.now() < 86_400_000 ? `Se renueva ${cuando(ms)} (${falta})` : `Se renueva ${falta}`;
}

function Barras({ info }: { info?: UsageInfo }) {
  if (!info) return <div className="uso-note shimmer">Consultando…</div>;
  if (info.error) return <div className="uso-note">No se pudo consultar: {info.error}</div>;
  return (
    <>
      {info.windows.length === 0 && <div className="uso-note">Sin datos de uso ahora mismo.</div>}
      {info.windows.map((w) => {
        const p = porcentaje(w);
        return (
          <div className="uso-row" key={w.key}>
            <div className="uso-top"><span>{w.label}</span><b>{w.sinDato ? '—' : `${p}%`}</b></div>
            <div className="uso-bar"><i className={p >= 90 ? 'is-hot' : p >= 70 ? 'is-warm' : ''} style={{ width: w.sinDato ? 0 : `${p}%` }} /></div>
            {w.sinDato
              ? <div className="uso-reset">Claude solo da este número cuando la ventana está alta: la cuenta va holgada.</div>
              : w.resetsAt ? <div className="uso-reset">{renueva(w.resetsAt)}</div> : null}
          </div>
        );
      })}
      {info.windows.some((w) => w.key === 'five_hour' && w.sinDato) && (
        // TODAS las cuentas tienen límite de 5 h; en las que van con setup-token la API solo da el número
        // cuando la ventana ya está alta (13/11/2026: antes se decía que «no tienen 5 h», y era falso).
        <div className="uso-note">Esta cuenta va con token: Claude solo dice el gasto de las 5 h cuando se acerca al límite (sí lo tiene, y al agotarse se marca aquí).</div>
      )}
      {info.status === 'rejected' && <div className="uso-note uso-bad">Sin cupo: Claude rechaza mensajes hasta que se renueve.</div>}
      <div className="aj-comprobado">Última comprobación: {new Date(info.at).toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' })}</div>
    </>
  );
}

export function Ajustes({ open, onClose }: { open: boolean; onClose: () => void }) {
  const agents = useStore((s) => s.agents);
  const cuentas = agents.filter((a) => a.kind === 'claude');
  const uso = useStore((s) => s.uso);
  const [ver, setVer] = useState<{ actual: string; codigo?: number; ultima?: { versionName: string; versionCode: number; url: string }; estado: 'mirando' | 'al-dia' | 'nueva' | 'error' }>({ actual: '…', estado: 'mirando' });

  const [actualizando, setActualizando] = useState(false);
  const cargarUso = (force = false) => {
    setActualizando(true);
    void useStore.getState().cargarUso(force).finally(() => setActualizando(false));
  };
  const buscar = async () => {
    setVer((v) => ({ ...v, estado: 'mirando' }));
    try {
      const c = cap();
      const e = c ? await llamar<Estado>(c, 'estado') : null;
      const r = await fetch(`${API_BASE}${RUTA_DESCARGAS}/version.json?t=${Date.now()}`, { cache: 'no-store' });
      const u = (await r.json()) as { versionName: string; versionCode: number; url: string };
      const nueva = e ? u.versionCode > e.versionCode : false;
      setVer({ actual: e ? e.versionName : `web ${__JC_BUILD__}`, codigo: e?.versionCode, ultima: u, estado: nueva ? 'nueva' : 'al-dia' });
    } catch { setVer((v) => ({ ...v, estado: 'error' })); }
  };
  const [apartado, setApartado] = useState<Apartado | null>(null);
  useEffect(() => { if (!open) setApartado(null); }, [open]);
  // el «atrás» del móvil vuelve del apartado al menú (no cierra Ajustes)
  useCapa(open && apartado !== null, () => setApartado(null));
  const [avisarSiempre, setAvisarSiempre] = useState<boolean | null>(null);
  const [rotar, setRotar] = useState<boolean | null>(null);
  useEffect(() => { if (open) { cargarUso(); void buscar(); api.avisos().then((a) => setAvisarSiempre(a.avisarSiempre)).catch(() => {}); api.rotacion().then((r) => setRotar(r.activa)).catch(() => {}); } /* eslint-disable-next-line */ }, [open]);

  return (
    <Sheet open={open} onClose={onClose} title={apartado ? APARTADOS.find((a) => a.k === apartado)!.t : 'Ajustes'}>
      {apartado === null && (
        <div className="aj-menu">
          {APARTADOS.filter((a) => !a.soloApk || esApk()).map((a) => (
            <button type="button" className={`aj-item ${a.k === 'sesion' ? 'is-salir' : ''}`} key={a.k} onClick={() => setApartado(a.k)} style={{ ['--ic' as string]: a.col }}>
              <span className="aj-item-ic" aria-hidden><Ic n={a.k} size={22} /></span>
              <span className="aj-item-t"><b>{a.t}</b><small>{a.d}</small></span>
              <span className="aj-item-fl" aria-hidden>›</span>
            </button>
          ))}
        </div>
      )}
      {apartado !== null && <button type="button" className="aj-volver" onClick={() => setApartado(null)}>‹ Ajustes</button>}

      {apartado === 'uso' && (<>
      <div className="aj-ver">
        <label className="mv-sw">
          <span>
            <b>Cambiar de cuenta solo al quedarse sin cupo</b>
            <small>{rotar ? 'Si una cuenta se agota, el chat sigue solo con la siguiente (en el orden configurado en el servidor). Los chats nuevos no empiezan en una cuenta agotada.' : 'Desactivado: si la cuenta se agota, el chat se para y la cambias tú'}</small>
          </span>
          <input type="checkbox" checked={!!rotar} disabled={rotar === null}
            onChange={(x) => { const v = x.target.checked; setRotar(v); api.setRotacion({ activa: v }).then((r) => setRotar(r.activa)).catch(() => setRotar(!v)); }} />
        </label>
      </div>
      {cuentas.map((a) => (
        <div className="aj-cta" key={a.id}>
          <div className="aj-cta-t">
            <AgentIcon kind="claude" size={20} /> {a.label.split('·')[1]?.trim() ?? a.label}
            {sinCupo5h(uso[a.id.split(':')[1] ?? '']) && <span className="aj-cta-sin">sin cupo de 5 h</span>}
          </div>
          <UsoChips info={uso[a.id.split(':')[1] ?? '']} />
          <Barras info={uso[a.id.split(':')[1] ?? '']} />
        </div>
      ))}
      <button type="button" className="btn btn-block" onClick={() => cargarUso(true)} disabled={actualizando}>{actualizando ? 'Actualizando…' : 'Actualizar uso'}</button>
      </>)}

      {apartado === 'app' && (<>
      <div className="aj-ver">
        <div className="uso-top"><span>Tu versión</span><b>{ver.actual}</b></div>
        {ver.ultima && <div className="uso-top"><span>Última publicada</span><b>{ver.ultima.versionName}</b></div>}
        <div className={`uso-note ${ver.estado === 'nueva' ? 'uso-bad' : ''}`}>
          {ver.estado === 'mirando' ? 'Buscando…' : ver.estado === 'error' ? 'No se pudo comprobar.' : ver.estado === 'nueva' ? 'Hay una versión nueva de la app.' : 'Tienes la última versión.'}
        </div>
        {ver.estado === 'nueva' && ver.ultima && (
          <button type="button" className="btn btn-primary btn-block" onClick={() => { const c = cap(); if (c) void llamar(c, 'abrir', { url: ver.ultima!.url }); else window.open(ver.ultima!.url, '_blank'); }}>Descargar e instalar</button>
        )}
        <button type="button" className="btn btn-block" onClick={() => { void buscar(); }}>Buscar actualización</button>
      </div>
      </>)}

      {apartado === 'avisos' && (<>
      <div className="aj-ver">
        <label className="mv-sw">
          <span>
            <b>Avisar al móvil aunque esté usando el ordenador</b>
            <small>{avisarSiempre ? 'El móvil avisa siempre que una IA termina' : 'Si estás usando Jarvis en un ordenador, el móvil no suena'}</small>
          </span>
          <input type="checkbox" checked={!!avisarSiempre} disabled={avisarSiempre === null}
            onChange={(x) => { const v = x.target.checked; setAvisarSiempre(v); api.setAvisos({ avisarSiempre: v }).then((a) => setAvisarSiempre(a.avisarSiempre)).catch(() => setAvisarSiempre(!v)); }} />
        </label>
      </div>
      </>)}

      {apartado === 'movil' && <MovilAjustes open={open} />}

      {apartado === 'dispositivos' && <Dispositivos open={open} />}

      {apartado === 'sesion' && (<>
        <div className="uso-note">Este dispositivo dejará de tener acceso hasta que vuelvas a poner la contraseña. Los demás siguen dentro.</div>
        <button type="button" className="btn btn-block btn-danger" onClick={() => {
          if (!window.confirm('¿Cerrar sesión en este dispositivo?')) return;
          void api.salir().catch(() => {}).finally(() => { auth.clear(); location.reload(); });
        }}>Cerrar sesión</button>
      </>)}
    </Sheet>
  );
}
