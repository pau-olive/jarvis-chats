// Ajustes → «Este móvil para tus IAs»: activa la conexión permanente (MovilService) y guía para dar cada
// permiso. Solo existe en la APK con el plugin nativo «Movil» (android-app/.../MovilPlugin.java).
import { useEffect, useState } from 'react';
import { auth } from '../api';
import { BACKEND_REMOTO, RUTA_DESCARGAS } from '../config';

type Cap = { isNativePlatform?: () => boolean; PluginHeaders?: { name: string }[]; nativePromise?: <T>(p: string, m: string, o?: Record<string, unknown>) => Promise<T> };
type Estado = { activo: boolean; avisos: boolean; control_disponible?: boolean; conectado: boolean; error?: string; dispositivo: string; permisos: Record<string, boolean> };

const capN = (): Cap | null => {
  const c = (window as unknown as { Capacitor?: Cap }).Capacitor;
  return c?.isNativePlatform?.() && c.nativePromise ? c : null;
};
const tienePlugin = (c: Cap) => !!c.PluginHeaders?.some((h) => h.name === 'Movil');
const movil = <T,>(m: string, o?: Record<string, unknown>) => capN()!.nativePromise!<T>('Movil', m, o);

// en orden: lo primero es lo que hace falta para que funcione siempre
const PERMISOS: { k: string; t: string; d: string }[] = [
  { k: 'avisos', t: 'Notificaciones de Jarvis', d: 'para el aviso fijo de conexión y los avisos de tus IAs' },
  { k: 'bateria', t: 'Batería sin restricciones', d: 'que Android no corte la conexión con el móvil en reposo' },
  { k: 'accesibilidad', t: 'Ver y usar la pantalla', d: 'capturas, tocar, escribir, abrir apps (Accesibilidad → Jarvis · control del móvil)' },
  { k: 'notificaciones', t: 'Leer y responder notificaciones', d: 'WhatsApp, Telegram, correo… y responder desde ellas' },
  { k: 'superposicion', t: 'Mostrar sobre otras apps', d: 'para poder abrir apps y enlaces aunque Jarvis esté cerrada' },
  { k: 'sms', t: 'SMS', d: 'leer y enviar SMS' },
  { k: 'llamadas', t: 'Llamadas', d: 'registro de llamadas, llamar y colgar' },
  { k: 'contactos', t: 'Contactos', d: 'buscar teléfonos y correos' },
  { k: 'calendario', t: 'Calendario', d: 'ver y crear eventos' },
  { k: 'ubicacion', t: 'Ubicación', d: 'saber dónde está el móvil' },
  { k: 'ubicacion_siempre', t: 'Ubicación «Permitir siempre»', d: 'también con la app cerrada (elige «Permitir todo el tiempo»)' },
  { k: 'archivos', t: 'Todos los archivos', d: 'ver, traer y dejar archivos de cualquier tamaño' },
  { k: 'fotos', t: 'Fotos y vídeos', d: 'ver tus últimas fotos y capturas' },
  { k: 'ajustes_sistema', t: 'Modificar ajustes del sistema', d: 'cambiar el brillo' },
  { k: 'no_molestar', t: 'Acceso a «No molestar»', d: 'activar y quitar el modo No molestar' },
];

/**
 * Al abrir la app (y al volver a ella): le pasa la sesión al servicio nativo para que lleguen los avisos
 * de «tarea terminada», pide una vez el permiso de notificaciones y, si se abrió tocando un aviso, va a ese chat.
 */
export async function iniciarMovil(abrirChat: (id: string) => void) {
  const c = capN();
  const tok = auth.get();
  if (!c || !tienePlugin(c) || !tok) return;
  try {
    await movil('token', { token: tok });
    const p = await movil<{ chat?: string | null }>('chatPendiente');
    if (p?.chat) abrirChat(p.chat);
    const e = await movil<Estado>('estado');
    let pedido = false;
    try { pedido = localStorage.getItem('jc.avisosPedido') === '1'; } catch { /* sin almacenamiento */ }
    if (e.avisos && !e.permisos.avisos && !pedido) {
      try { localStorage.setItem('jc.avisosPedido', '1'); } catch { /* idem */ }
      await movil('pedir', { permiso: 'avisos' });
    }
  } catch { /* APK sin el plugin o sin sesión: nada */ }
}

/** Pasa al servicio nativo el token actual (p. ej. tras canjear el token maestro por una sesión propia). */
export async function pasarTokenAlMovil() {
  const c = capN(), tok = auth.get();
  if (!c || !tienePlugin(c) || !tok) return;
  try { await movil('token', { token: tok }); } catch { /* sin plugin */ }
}

/** ¿Es la APK «Jarvis Control» (sabor control)? Esa app solo enseña el control del móvil, sin chats. */
let _control: Promise<boolean> | null = null;
export function esAppControl(): Promise<boolean> {
  if (_control) return _control;
  const c = capN();
  if (!c || !tienePlugin(c)) return (_control = Promise.resolve(false));
  return (_control = movil<Estado>('estado').then((e) => e.control_disponible === true).catch(() => false));
}

export function MovilAjustes({ open, soloControl = false }: { open: boolean; soloControl?: boolean }) {
  const [e, setE] = useState<Estado | null>(null);
  const [falta, setFalta] = useState(false);
  const c = capN();

  const leer = async () => {
    const cc = capN();
    if (!cc || !tienePlugin(cc)) { setFalta(!!cc); return; }
    try { setE(await movil<Estado>('estado')); } catch { /* sin plugin */ }
  };
  useEffect(() => {
    if (!open) return;
    void leer();
    // al volver de los ajustes de Android, y cada 2 s mientras está abierto, se refresca
    const t = setInterval(() => { void leer(); }, 2000);
    const v = () => { if (document.visibilityState === 'visible') void leer(); };
    document.addEventListener('visibilitychange', v);
    return () => { clearInterval(t); document.removeEventListener('visibilitychange', v); };
  }, [open]);

  if (!c) return null;   // en el navegador no hay móvil que controlar
  if (falta || !e) {
    return (
      <>
        <div className="pick-sec">Este móvil para tus IAs</div>
        <div className="uso-note">{falta ? 'Actualiza la app (arriba, «Descargar e instalar») para que tus IAs puedan usar este móvil.' : 'Cargando…'}</div>
      </>
    );
  }
  const faltan = PERMISOS.filter((p) => !e.permisos[p.k]);
  const pedir = (k: string) => { void movil('pedir', { permiso: k }).then(leer); };
  const activar = async (on: boolean) => {
    if (on) await movil('activar', { token: auth.get() ?? '' }); else await movil('desactivar');
    void leer();
  };

  return (
    <>
      {!soloControl && <>
      <div className="pick-sec">Avisos</div>
      <div className="aj-ver">
        <label className="mv-sw">
          <span>
            <b>Avisarme cuando una IA termine</b>
            <small>{e.permisos.avisos ? 'Notificación al acabar cada tarea (no si estás mirando la app)' : 'Falta el permiso de notificaciones'}</small>
          </span>
          <input type="checkbox" checked={e.avisos} onChange={(x) => { void movil('avisos', { on: x.target.checked }).then(leer); }} />
        </label>
        {e.avisos && !e.permisos.avisos && <button type="button" className="btn btn-primary btn-block" onClick={() => pedir('avisos')}>Permitir notificaciones</button>}
        {e.avisos && !e.permisos.bateria && <button type="button" className="btn btn-block" onClick={() => pedir('bateria')}>Que lleguen siempre (batería sin restricciones)</button>}
      </div>
      </>}

      {e.control_disponible === false ? (
        <>
          <div className="pick-sec">Este móvil para tus IAs</div>
          <div className="aj-ver">
            <div className="uso-note">
              Para que tus IAs usen el móvil (ver la pantalla, tocar, notificaciones, SMS…) instala la app aparte <b>Jarvis Control</b>.
              Va separada porque Google desconfía de esos permisos: si la bloquea o la quita, esta app y tus chats siguen igual.
              Si Google avisa al instalarla: «Más detalles» → «Instalar de todas formas».
            </div>
            <button type="button" className="btn btn-primary btn-block" onClick={() => { void capN()!.nativePromise!('Actualizador', 'abrir', { url: `${BACKEND_REMOTO}${RUTA_DESCARGAS}/JarvisControl.apk?v=${Date.now()}` }); }}>Descargar Jarvis Control</button>
          </div>
        </>
      ) : <>
      <div className="pick-sec">Este móvil para tus IAs</div>
      <div className="aj-ver">
        <label className="mv-sw">
          <span>
            <b>Dejar que tus IAs usen este móvil</b>
            <small>{e.dispositivo}</small>
          </span>
          <input type="checkbox" checked={e.activo} onChange={(x) => { void activar(x.target.checked); }} />
        </label>
        {(e.activo || e.avisos) && (
          <div className={`uso-note ${e.conectado ? '' : 'uso-bad'}`}>
            {e.conectado ? (e.activo ? '● Conectado: Claude, Codex y el resto lo pueden usar con el comando «movil».' : '● Conectado para los avisos.') : `○ Sin conexión todavía${e.error ? ` (${e.error})` : ''}. Reintenta solo.`}
          </div>
        )}
        {e.activo && (
          <>
            <div className="uso-top"><span>Permisos</span><b>{PERMISOS.length - faltan.length}/{PERMISOS.length}</b></div>
            {faltan.length > 0 && (
              <button type="button" className="btn btn-primary btn-block" onClick={() => pedir(faltan[0].k)}>
                Dar el siguiente: {faltan[0].t}
              </button>
            )}
            <div className="mv-lista">
              {PERMISOS.map((p) => (
                <div className="mv-perm" key={p.k}>
                  <span className={`mv-ok ${e.permisos[p.k] ? 'si' : ''}`}>{e.permisos[p.k] ? '✓' : '·'}</span>
                  <span className="mv-txt"><b>{p.t}</b><small>{p.d}</small></span>
                  {!e.permisos[p.k] && <button type="button" className="btn mv-btn" onClick={() => pedir(p.k)}>Dar</button>}
                </div>
              ))}
            </div>
            <div className="uso-note mv-nota">
              Si «Ver y usar la pantalla» o «Leer notificaciones» salen en gris: ficha de la app → ⋮ (arriba a la derecha) → «Permitir ajustes restringidos», y vuelve a darle.
            </div>
            <button type="button" className="btn btn-block" onClick={() => pedir('app')}>Abrir la ficha de la app</button>
          </>
        )}
      </div>
      </>}
    </>
  );
}
