// Aviso discreto de versión nueva. Aislado: solo se monta en App.tsx.
//  - En la APK habla con el plugin nativo «Actualizador» (android-app/.../ActualizadorPlugin.java):
//    · confirma que esta web arrancó bien (si no, la APK vuelve sola a la versión anterior);
//    · si hay una APK nueva publicada → «Nueva versión de la app · Actualizar» (abre la descarga);
//    · si ya se descargó una web nueva → «Nueva versión lista · Recargar».
//  - En el navegador compara su build con /jc-web.json → «Nueva versión · Recargar».
import { useEffect, useState } from 'react';
import { IcX } from './Icons';
import { API_BASE, RUTA_DESCARGAS } from '../config';
import { esAppControl } from './MovilAjustes';
import './AvisoActualizacion.css';

declare const __JC_BUILD__: string;

type Cap = {
  isNativePlatform?: () => boolean;
  PluginHeaders?: { name: string }[];
  nativePromise?: <T>(plugin: string, method: string, opts?: Record<string, unknown>) => Promise<T>;
};
type Estado = {
  versionCode: number;
  versionName: string;
  web: { actual: string | null; lista: string | null };
  apk: { versionCode: number; versionName: string; url: string } | null;
};
type Aviso = { clave: string; texto: string; boton: string; accion: () => void };

const CADA_MS = 10 * 60 * 1000;

function nativo(): Cap | null {
  const c = (window as unknown as { Capacitor?: Cap }).Capacitor;
  if (!c?.isNativePlatform?.() || !c.nativePromise) return null;
  return c.PluginHeaders?.some((h) => h.name === 'Actualizador') ? c : null;
}
const llamar = <T,>(c: Cap, metodo: string, opts?: Record<string, unknown>) => c.nativePromise!<T>('Actualizador', metodo, opts);

export function AvisoActualizacion() {
  const [aviso, setAviso] = useState<Aviso | null>(null);
  const [cerrado, setCerrado] = useState<string | null>(null);

  useEffect(() => {
    const cap = nativo();
    let vivo = true;

    const comprobar = async () => {
      try {
        if (cap) {
          const e = await llamar<Estado>(cap, 'estado');
          if (!vivo) return;
          // lo que sabe la APK puede tener hasta 10 min: se mira también aquí, directo y sin caché
          try {
            const fich = (await esAppControl()) ? 'version-control.json' : 'version.json'; // cada app, su APK
            const r = await fetch(`${API_BASE}${RUTA_DESCARGAS}/${fich}?t=${Date.now()}`, { cache: 'no-store' });
            if (r.ok) {
              const v = (await r.json()) as { versionCode: number; versionName: string; url: string };
              if (v.versionCode && (!e.apk || v.versionCode > e.apk.versionCode)) e.apk = v;
            }
          } catch { /* sin red: vale lo de la APK */ }
          if (!vivo) return;
          if (e.apk && e.apk.url && e.apk.versionCode > e.versionCode) {
            const url = e.apk.url;
            setAviso({ clave: `apk-${e.apk.versionCode}`, texto: 'Nueva versión de la app', boton: 'Actualizar',
              accion: () => { void llamar(cap, 'abrir', { url }); } });
          } else if (e.web.lista) {
            setAviso({ clave: `web-${e.web.lista}`, texto: 'Nueva versión lista', boton: 'Recargar',
              accion: () => { void llamar(cap, 'aplicar').catch(() => location.reload()); } });
          } else setAviso(null);
        } else {
          const r = await fetch(`./jc-web.json?t=${Date.now()}`, { cache: 'no-store' });
          if (!r.ok) return;
          const m = (await r.json()) as { build?: string };
          if (!vivo) return;
          if (m.build && m.build !== __JC_BUILD__) {
            setAviso({ clave: `web-${m.build}`, texto: 'Nueva versión', boton: 'Recargar', accion: () => location.reload() });
          }
        }
      } catch { /* sin conexión: ya se mirará luego */ }
    };

    if (cap) void llamar(cap, 'confirmar').catch(() => {});
    // La APK busca en segundo plano al arrancar: se mira un poco después y luego cada rato.
    const t0 = setTimeout(comprobar, cap ? 8000 : 3000);
    const iv = setInterval(comprobar, CADA_MS);
    const vis = () => { if (document.visibilityState === 'visible') void comprobar(); };
    document.addEventListener('visibilitychange', vis);
    return () => { vivo = false; clearTimeout(t0); clearInterval(iv); document.removeEventListener('visibilitychange', vis); };
  }, []);

  if (!aviso || cerrado === aviso.clave) return null;
  return (
    <div className="aviso-act" role="status">
      <span className="aviso-act-punto" aria-hidden />
      <span className="aviso-act-texto">{aviso.texto}</span>
      <button type="button" className="aviso-act-boton" onClick={aviso.accion}>{aviso.boton}</button>
      <button type="button" className="aviso-act-cerrar" aria-label="Cerrar aviso" onClick={() => setCerrado(aviso.clave)}><IcX size={14} /></button>
    </div>
  );
}
