import { useEffect, useState } from 'react';
import { api, type UsageInfo, type UsageWindow } from '../api';
import { Sheet } from './Sheet';
import './uso.css';

function cuando(ms: number): string {
  if (!ms) return '';
  const d = ms - Date.now();
  if (d <= 0) return 'ahora';
  const m = Math.round(d / 60000);
  if (m < 60) return `en ${m} min`;
  const h = Math.floor(m / 60);
  if (h < 24) return `en ${h} h ${m % 60} min`;
  return new Date(ms).toLocaleString('es-ES', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
}

/** «Se renueva en 42 min (a las 14:10)» o «Se renueva el lun 17 a las 14:00» (hora de España). */
function renueva(ms: number): string {
  const falta = vuelveA(ms).replace('vuelve ', '');
  return ms - Date.now() < 86_400_000 ? `Se renueva ${cuando(ms)} (${falta})` : `Se renueva ${falta}`;
}

// ---- Indicadores discretos «5 h» y «Semana» (selector de cuenta y Ajustes) ----
// Siempre en hora de España, aunque el móvil o el Windows estén en otra zona.
const TZ = 'Europe/Madrid';
const fHora = new Intl.DateTimeFormat('es-ES', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const fDia = new Intl.DateTimeFormat('es-ES', { timeZone: TZ, weekday: 'short', day: 'numeric' });
const fYmd = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' });

/** «vuelve a las 14:10», «vuelve mañana a las 9:00», «vuelve el lun 17 a las 14:00» (hora de España) */
export function vuelveA(ms: number, now = Date.now()): string {
  if (!ms) return '';
  const hora = fHora.format(ms);
  const dia = (t: number) => Date.parse(`${fYmd.format(t)}T00:00:00Z`);
  const dias = Math.round((dia(ms) - dia(now)) / 86_400_000);
  if (dias <= 0) return `vuelve a las ${hora}`;
  if (dias === 1) return `vuelve mañana a las ${hora}`;
  return `vuelve el ${fDia.format(ms)} a las ${hora}`;
}

export const porcentaje = (w: UsageWindow) => Math.min(100, Math.round(w.utilization * 100));
export const sinCupo = (w?: UsageWindow) => !!w && !w.sinDato && w.utilization >= 1;
export const ventanaDe = (info: UsageInfo | undefined, key: string) => info?.windows.find((w) => w.key === key);
/** la cuenta está sin cupo de 5 h (lo importante al elegirla) */
export const sinCupo5h = (info?: UsageInfo) => sinCupo(ventanaDe(info, 'five_hour'));

function Chip({ w, titulo }: { w: UsageWindow; titulo: string }) {
  const p = porcentaje(w);
  const cls = w.sinDato ? 'is-vacio' : p >= 100 ? 'is-lleno' : p >= 90 ? 'is-hot' : p >= 70 ? 'is-warm' : '';
  const detalle = w.sinDato
    ? `${titulo}: Claude solo da este número cuando la ventana está alta, así que la cuenta va holgada aquí. Si se agota, se marca igual (se nota en el error de la cuenta).`
    : `${titulo}: ${p} % usado${w.resetsAt ? ` · se renueva ${cuando(w.resetsAt)}` : ''}${w.deError ? ' · lo dijo el error de la cuenta, no la API' : ''}`;
  return (
    <span className={`chip-uso ${cls}`} title={detalle}>
      <b>{w.label}</b>
      {w.sinDato ? <span className="chip-ok">holgado</span> : <span className="chip-pct">{p === 100 ? 'sin cupo' : `${p} %`}</span>}
      {!w.sinDato && w.resetsAt ? <span className="chip-res">· {vuelveA(w.resetsAt)}</span> : null}
    </span>
  );
}

/** Los dos indicadores de una cuenta: «5 h 42 % · vuelve a las 14:10» y «Semana 37 % · vuelve el lun 17…». */
export function UsoChips({ info, className = '' }: { info?: UsageInfo; className?: string }) {
  if (!info) return <span className={`uso-chips ${className}`}><span className="chip-uso is-vacio shimmer"><b>5 h</b></span><span className="chip-uso is-vacio shimmer"><b>Semana</b></span></span>;
  if (info.error && !info.windows.length) return <span className={`uso-chips ${className}`}><span className="chip-uso is-vacio" title={info.error}>uso no disponible</span></span>;
  const cinco = ventanaDe(info, 'five_hour');
  const semana = ventanaDe(info, 'seven_day');
  return (
    <span className={`uso-chips ${className}`}>
      {cinco && <Chip w={cinco} titulo="Límite de 5 h" />}
      {semana && <Chip w={semana} titulo="Límite semanal" />}
    </span>
  );
}

/** /usage: cuánto lleva gastado la cuenta de Claude en la ventana de 5 h y en la semana. */
export function UsoSheet({ open, onClose, account }: { open: boolean; onClose: () => void; account: string }) {
  const [info, setInfo] = useState<UsageInfo | null>(null);
  const [cargando, setCargando] = useState(false);
  const cargar = (force: boolean) => {
    setCargando(true);
    api.usage(account, force).then(setInfo).catch((e) => setInfo({ account, windows: [], error: (e as Error).message, at: Date.now() })).finally(() => setCargando(false));
  };
  useEffect(() => { if (open) { setInfo(null); cargar(false); } /* eslint-disable-next-line */ }, [open, account]);
  return (
    <Sheet open={open} onClose={onClose} title={`Uso · ${account || 'Claude'}`}>
      {cargando && !info && <div className="uso-note shimmer">Consultando el uso…</div>}
      {info?.error && <div className="uso-note">No se pudo consultar: {info.error}</div>}
      {info && !info.error && info.windows.length === 0 && <div className="uso-note">Esta cuenta no devuelve datos de uso ahora mismo.</div>}
      {info?.windows.map((w) => {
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
      {info?.status === 'rejected' && <div className="uso-note uso-bad">Cuenta sin cupo: Claude rechaza los mensajes hasta que se renueve.</div>}
      <button type="button" className="btn btn-block sheet-ok" onClick={() => cargar(true)} disabled={cargando}>{cargando ? 'Actualizando…' : 'Actualizar'}</button>
    </Sheet>
  );
}
