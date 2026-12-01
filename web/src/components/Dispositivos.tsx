// Ajustes → Dispositivos y sesiones:
//  - equipos que la IA puede controlar (HP, ASUS, PC principal, móvil) y si están encendidos ahora;
//  - dispositivos con la sesión de la app iniciada (cada uno con su propio token), con botón para echarlos;
//  - cada cuánto caducan las sesiones (Pau lo cambia cuando quiera).
import { useEffect, useState } from 'react';
import { api } from '../api';
import type { Dispositivos as Datos, EquipoControlado } from '../../../shared/types';
import { toast } from '../toast';
import { Ic } from './Ic';

function duracion(ms: number): string {
  if (!ms) return 'Nunca';
  const h = ms / 3_600_000;
  if (h < 24) return h === 1 ? '1 hora' : `${Math.round(h)} horas`;
  const d = Math.round(h / 24);
  return d === 1 ? '1 día' : `${d} días`;
}

function hace(ms: number): string {
  const s = Math.max(0, Date.now() - ms) / 1000;
  if (s < 90) return 'ahora mismo';
  if (s < 3600) return `hace ${Math.round(s / 60)} min`;
  if (s < 86400) return `hace ${Math.round(s / 3600)} h`;
  return `hace ${Math.round(s / 86400)} días`;
}

const fecha = (ms: number) => new Date(ms).toLocaleString('es-ES', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

const ESTADO_TXT = {
  online: 'Encendido y conectado',
  offline: 'Apagado o sin conexión',
  desconocido: 'No se pudo comprobar',
} as const;

/** Una tarjeta de equipo que se despliega para ver lo que Jarvis puede hacer en él. */
function Equipo({ e }: { e: EquipoControlado }) {
  const [abierto, setAbierto] = useState(false);
  const n = e.capacidades.length;
  return (
    <div className={`dv-fila dv-equipo ${abierto ? 'is-abierto' : ''}`}>
      <button type="button" className="dv-cab" aria-expanded={abierto} onClick={() => setAbierto((v) => !v)}>
        <span className={`dv-eqic dv-${e.estado}`} aria-hidden><Ic n={e.tipo === 'movil' ? 'movil' : 'pc'} size={20} /></span>
        <span className="dv-txt">
          <b>{e.nombre}</b>
          <small><i className={`dv-punto dv-${e.estado}`} />{ESTADO_TXT[e.estado]}{e.detalle ? ` · ${e.detalle}` : ''}</small>
        </span>
        {n > 0 && <span className="dv-cuenta">{n}</span>}
        {n > 0 && <span className="dv-chev" aria-hidden>›</span>}
      </button>
      {abierto && n > 0 && (
        <div className="dv-caps">
          <div className="dv-caps-tit">Lo que Jarvis puede hacer aquí</div>
          {e.capacidades.map((c) => (
            <div className="dv-cap" key={c.t}>
              <span className="dv-cap-ic" aria-hidden><Ic n={c.ic} size={18} /></span>
              <span className="dv-cap-t"><b>{c.t}</b>{c.d && <small>{c.d}</small>}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export function Dispositivos({ open }: { open: boolean }) {
  const [d, setD] = useState<Datos | null>(null);
  const [err, setErr] = useState('');
  const [ocupado, setOcupado] = useState(false);
  const [enlace, setEnlace] = useState<string>('');
  const [copiado, setCopiado] = useState(false);

  const cargar = () => { api.dispositivos().then((x) => { setD(x); setErr(''); }).catch((e) => setErr((e as Error).message)); };
  useEffect(() => {
    if (!open) return;
    cargar();
    api.enrolarInfo().then((i) => setEnlace(i.disponible ? i.enlace : '')).catch(() => {});
    const t = setInterval(cargar, 20_000);
    return () => clearInterval(t);
  }, [open]);

  const copiarEnlace = async () => {
    try { await navigator.clipboard.writeText(enlace); setCopiado(true); setTimeout(() => setCopiado(false), 1800); }
    catch { toast('No se pudo copiar'); }
  };

  const echar = async (id: string, nombre: string) => {
    if (!window.confirm(`¿Cerrar la sesión de «${nombre}»? Tendrá que volver a poner la contraseña.`)) return;
    setOcupado(true);
    try { await api.revocarSesion(id); toast('Sesión cerrada en ese dispositivo'); cargar(); }
    catch (e) { toast((e as Error).message); }
    finally { setOcupado(false); }
  };
  const echarOtras = async () => {
    if (!window.confirm('¿Cerrar la sesión en TODOS los demás dispositivos? Solo seguirá dentro este.')) return;
    setOcupado(true);
    try { const r = await api.revocarOtras(); toast(r.cerradas ? `${r.cerradas} sesiones cerradas` : 'No había otras sesiones'); cargar(); }
    catch (e) { toast((e as Error).message); }
    finally { setOcupado(false); }
  };
  const cambiarCaducidad = async (ms: number) => {
    const aviso = ms
      ? `Cada sesión durará ${duracion(ms)} desde que se puso la contraseña. Las que ya pasen de ese tiempo se cierran ahora (también esta, si es más antigua).`
      : 'Las sesiones no caducarán nunca (solo se cierran si las echas tú).';
    if (!window.confirm(`${aviso}\n\n¿Cambiarlo?`)) { cargar(); return; }
    setOcupado(true);
    try {
      const r = await api.setCaducidad(ms);
      toast(r.cerradas ? `Guardado. Se han cerrado ${r.cerradas} sesiones caducadas` : 'Guardado');
      cargar();
    } catch (e) { toast((e as Error).message); }
    finally { setOcupado(false); }
  };
  const cambiarCaducidadSesion = async (id: string, ms: number) => {
    setOcupado(true);
    try {
      const r = await api.setCaducidadSesion(id, ms);
      toast(r.cerradas ? 'Sesión cerrada (ya pasaba del nuevo límite)' : 'Caducidad de ese dispositivo guardada');
      cargar();
    } catch (e) { toast((e as Error).message); }
    finally { setOcupado(false); }
  };

  if (err && !d) return <div className="uso-note uso-bad">No se pudo cargar: {err}</div>;
  if (!d) return <div className="uso-note shimmer">Cargando…</div>;

  const otras = d.sesiones.filter((s) => !s.actual).length;

  return (
    <>
      <div className="pick-sec">Equipos que puede controlar Jarvis</div>
      <div className="uso-note dv-ayuda">Toca un equipo para ver todo lo que Jarvis puede hacer en él.</div>
      <div className="dv-lista">
        {d.equipos.map((e) => <Equipo e={e} key={e.nombre} />)}
      </div>

      <div className="dv-enrolar">
        <div className="dv-enrolar-ic" aria-hidden><Ic n="mas" size={24} /></div>
        <div className="dv-enrolar-txt">
          <b>Vincular un PC nuevo</b>
          <small>Abre este enlace <b>en el PC nuevo</b> (o envíaselo): descarga el paquete. Doble clic en <b>EJECUTAR.bat</b> → «Sí» y el PC se conecta solo a Jarvis.</small>
        </div>
        {enlace ? (<>
          <div className="dv-enlace">
            <span className="dv-enlace-url">{enlace.replace(/^https?:\/\//, '')}</span>
            <button type="button" className={`btn btn-sm ${copiado ? 'btn-ok' : 'btn-primary'}`} onClick={() => { void copiarEnlace(); }}>
              <Ic n={copiado ? 'dispositivos' : 'archivos'} size={15} /> {copiado ? 'Copiado' : 'Copiar'}
            </button>
          </div>
          <a className="dv-descaqui" href={api.enrolarPcUrl()} download>o descargar el paquete en este mismo dispositivo</a>
        </>) : (
          <a className="btn btn-primary btn-block" href={api.enrolarPcUrl()} download><Ic n="app" size={16} /> Descargar paquete de enrolado</a>
        )}
      </div>

      <div className="pick-sec">Dispositivos con la sesión iniciada ({d.sesiones.length})</div>
      {!d.propia && <div className="uso-note">Este dispositivo aún entra con el token antiguo compartido; se cambiará solo por una sesión propia al recargar.</div>}
      <div className="dv-lista">
        {d.sesiones.length === 0 && <div className="uso-note">Ninguna todavía. Cada dispositivo aparece aquí al iniciar sesión (o al abrir la app actualizada).</div>}
        {d.sesiones.map((s) => (
          <div className={`dv-fila dv-ses ${s.actual ? 'is-actual' : ''}`} key={s.id}>
            <div className="dv-ses-top">
              <span className="dv-txt">
                <b>{s.nombre}{s.actual && <span className="dv-este">este</span>}</b>
                <small>Activo {hace(s.vista)} · IP {s.ip}</small>
                <small>Entró el {fecha(s.creada)} · {s.caduca ? `caduca el ${fecha(s.caduca)}` : 'no caduca'}</small>
              </span>
              {!s.actual && <button type="button" className="btn btn-sm btn-danger" disabled={ocupado} onClick={() => { void echar(s.id, s.nombre); }}>Echar</button>}
            </div>
            <label className="dv-cad dv-cad-ses">
              <span>Dura {s.propia ? '(propia)' : '(por defecto)'}</span>
              <select value={s.caducaMs} disabled={ocupado} onChange={(e) => { void cambiarCaducidadSesion(s.id, Number(e.target.value)); }}>
                {[...new Set([...d.ajustes.opciones, s.caducaMs])].sort((a, b) => (a || Infinity) - (b || Infinity)).map((ms) => (
                  <option key={ms} value={ms}>{ms ? duracion(ms) : 'Nunca (no caduca)'}</option>
                ))}
              </select>
            </label>
          </div>
        ))}
      </div>
      {otras > 0 && <button type="button" className="btn btn-block btn-danger" disabled={ocupado} onClick={() => { void echarOtras(); }}>Cerrar sesión en todos los demás ({otras})</button>}

      <div className="pick-sec">Por defecto, cada sesión nueva dura</div>
      <div className="aj-ver">
        <label className="dv-cad">
          <span>Duración por defecto</span>
          <select value={d.ajustes.caducaMs} disabled={ocupado} onChange={(e) => { void cambiarCaducidad(Number(e.target.value)); }}>
            {[...new Set([...d.ajustes.opciones, d.ajustes.caducaMs])].sort((a, b) => (a || Infinity) - (b || Infinity)).map((ms) => (
              <option key={ms} value={ms}>{ms ? duracion(ms) : 'Nunca (no caduca)'}</option>
            ))}
          </select>
        </label>
        <div className="uso-note">Se aplica a las sesiones que no tengan una duración propia. Contado desde que el dispositivo puso la contraseña; al caducar, vuelve a entrar.</div>
      </div>
    </>
  );
}
