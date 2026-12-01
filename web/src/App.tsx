import { useCallback, useEffect, useRef, useState } from 'react';
import { api, auth, setOnUnauthorized, type ConnState } from './api';
import { MOCK } from './config';
import { useStore } from './store';
import { useToast } from './toast';
import { ChatList } from './components/ChatList';
import { ChatView } from './components/ChatView';
import { NewChat } from './components/NewChat';
import { Login } from './components/Login';
import { AvisoActualizacion } from './components/AvisoActualizacion';
import { Visor } from './components/Visor';
import { useAnchoLateral } from './lateral';
import { IcWifiOff } from './components/Icons';
import { iniciarMovil, esAppControl, MovilAjustes, pasarTokenAlMovil } from './components/MovilAjustes';
import { Mark } from './components/Icons';
import { registrarPantalla } from './atras';

type Ruta = { v: 'lista' } | { v: 'nuevo' } | { v: 'chat'; id: string };

function leerRuta(): Ruta {
  const h = window.location.hash.replace(/^#\/?/, '');
  if (h.startsWith('c/')) return { v: 'chat', id: decodeURIComponent(h.slice(2)) };
  if (h === 'nuevo') return { v: 'nuevo' };
  return { v: 'lista' };
}
function ir(r: Ruta, reemplazar = false) {
  const h = r.v === 'chat' ? `#/c/${encodeURIComponent(r.id)}` : r.v === 'nuevo' ? '#/nuevo' : '#/';
  if (reemplazar) history.replaceState(null, '', h); else history.pushState(null, '', h);
  window.dispatchEvent(new HashChangeEvent('hashchange'));
}

function useRuta(): Ruta {
  const [r, setR] = useState(leerRuta);
  useEffect(() => {
    const f = () => setR(leerRuta());
    window.addEventListener('hashchange', f);
    window.addEventListener('popstate', f);
    return () => { window.removeEventListener('hashchange', f); window.removeEventListener('popstate', f); };
  }, []);
  return r;
}

function useEscritorio() {
  const q = '(min-width: 900px)';
  const [d, setD] = useState(() => window.matchMedia(q).matches);
  useEffect(() => {
    const m = window.matchMedia(q);
    const f = () => setD(m.matches);
    m.addEventListener('change', f);
    return () => m.removeEventListener('change', f);
  }, []);
  return d;
}

/** Altura real visible (teclado incluido) para que el composer nunca quede tapado. */
function useAlturaVisible() {
  useEffect(() => {
    const vv = window.visualViewport;
    const f = () => {
      const h = vv ? vv.height : window.innerHeight;
      document.documentElement.style.setProperty('--app-h', `${Math.round(h)}px`);
      if (vv && vv.offsetTop > 0) window.scrollTo(0, 0);
    };
    f();
    vv?.addEventListener('resize', f);
    vv?.addEventListener('scroll', f);
    window.addEventListener('resize', f);
    return () => { vv?.removeEventListener('resize', f); vv?.removeEventListener('scroll', f); window.removeEventListener('resize', f); };
  }, []);
}

function Toasts() {
  const { toasts, hide } = useToast();
  return (
    <div className="toasts" aria-live="polite">
      {toasts.map((t) => (
        <div key={t.id} className="toast">
          <span>{t.text}</span>
          {t.action && <button type="button" onClick={() => { t.action!.run(); hide(t.id); }}>{t.action.label}</button>}
        </div>
      ))}
    </div>
  );
}

function AvisoConexion({ conn }: { conn: ConnState }) {
  const [ver, setVer] = useState(false);
  useEffect(() => {
    if (conn === 'open') { setVer(false); return; }
    const t = setTimeout(() => setVer(true), 2000);
    return () => clearTimeout(t);
  }, [conn]);
  if (!ver) return null;
  return <div className="conn"><IcWifiOff size={14} /> Sin conexión · reintentando…</div>;
}

function Principal() {
  const ruta = useRuta();
  const escritorio = useEscritorio();
  const conn = useStore((s) => s.conn);
  const huboCaida = useRef(false);

  // avisos «tarea terminada» en la APK: sesión al servicio nativo, permiso y abrir el chat del aviso
  useEffect(() => {
    const ini = () => { void iniciarMovil((id) => ir({ v: 'chat', id })); };
    ini();
    const v = () => { if (document.visibilityState === 'visible') ini(); };
    document.addEventListener('visibilitychange', v);
    return () => document.removeEventListener('visibilitychange', v);
  }, []);

  const resincronizar = useCallback(async () => {
    try {
      const [ag, l] = await Promise.all([api.agents(), api.chats({})]);
      const st = useStore.getState();
      st.setAgents(ag);
      st.setList(l.items, st.listLoaded ? st.nextCursor : l.nextCursor, false);
    } catch { /* el aviso de conexión ya lo cuenta */ }
    const r = leerRuta();
    if (r.v === 'chat' && useStore.getState().messages[r.id]?.loaded) {
      try { const m = await api.messages(r.id, { limit: 50 }); useStore.getState().setMessages(r.id, m.items, m.hasMore, 'replace', m.subagentes); } catch { /* */ }
    }
  }, []);

  useEffect(() => {
    void resincronizar();
    const st = useStore.getState();
    const cerrar = api.stream(st.seq, (e) => useStore.getState().apply(e), (s) => {
      if (s === 'closed') huboCaida.current = true;
      if (s === 'open' && huboCaida.current) { huboCaida.current = false; void resincronizar(); }
      useStore.getState().setConn(s);
    });
    let oculto = 0;
    const vis = () => {
      if (document.visibilityState === 'hidden') oculto = Date.now();
      else if (oculto && Date.now() - oculto > 3000) void resincronizar();
    };
    document.addEventListener('visibilitychange', vis);
    return () => { cerrar(); document.removeEventListener('visibilitychange', vis); };
  }, [resincronizar]);

  const abrir = useCallback((id: string) => ir({ v: 'chat', id }, leerRuta().v === 'chat' && escritorio), [escritorio]);
  const nuevo = useCallback(() => ir({ v: 'nuevo' }), []);
  const volver = useCallback(() => {
    if (history.length > 1 && leerRuta().v !== 'lista') {
      const antes = location.hash;
      history.back();
      // la app puede haberse abierto directamente en un chat (aviso): si no había a dónde volver, a la lista
      setTimeout(() => { if (location.hash === antes && leerRuta().v !== 'lista') ir({ v: 'lista' }, true); }, 120);
    } else ir({ v: 'lista' }, true);
  }, []);
  const creado = useCallback((id: string) => ir({ v: 'chat', id }, true), []);

  // «atrás» del móvil cuando no queda nada abierto encima: de un chat (o de «Nuevo chat») a la lista;
  // en la lista devuelve false y la APK se va a segundo plano. Ver atras.ts.
  useEffect(() => registrarPantalla(() => {
    if (leerRuta().v === 'lista') return false;
    volver();
    return true;
  }), [volver]);

  const lat = useAnchoLateral();
  const activo = ruta.v === 'chat' ? ruta.id : undefined;
  const main = ruta.v === 'chat'
    ? <ChatView key={ruta.id} chatId={ruta.id} movil={!escritorio} onBack={volver} />
    : <NewChat key="nuevo" movil={!escritorio} onBack={volver} onCreated={creado} />;

  return (
    <div className={`app ${escritorio ? 'is-desktop' : 'is-mobile'}`}>
      {escritorio ? (
        <>
          <aside className={`side ${lat.arrastrando ? 'is-arrastrando' : ''}`} style={{ width: lat.ancho }}>
            <ChatList activeId={activo} onOpen={abrir} onNew={nuevo} movil={false} />
            <div className="side-borde" onPointerDown={lat.empezar} onDoubleClick={lat.normal} title="Arrastra para cambiar el ancho (doble clic: normal)" />
          </aside>
          <main className="main">{main}</main>
        </>
      ) : (
        <div className="stack">
          <div className={`screen screen-list ${ruta.v !== 'lista' ? 'is-under' : ''}`}><ChatList activeId={activo} onOpen={abrir} onNew={nuevo} movil aLaVista={ruta.v === 'lista'} /></div>
          {ruta.v !== 'lista' && <div className="screen screen-top" key={ruta.v === 'chat' ? ruta.id : 'nuevo'}>{main}</div>}
        </div>
      )}
      <AvisoConexion conn={conn} />
    </div>
  );
}

/** APK «Jarvis Control»: solo el control del móvil para las IAs. Los chats están en la app «Jarvis». */
function ControlApp() {
  useEffect(() => { void iniciarMovil(() => {}); }, []); // pasa la sesión al servicio nativo
  return (
    <div className="control-app">
      <div className="control-cab">
        <Mark size={40} className="hero-mark" />
        <h1 className="login-t">Jarvis Control</h1>
        <p className="login-s">Deja que tus IAs usen este móvil. Aquí no hay chats: tus conversaciones están en la app <b>Jarvis</b>.</p>
      </div>
      <MovilAjustes open soloControl />
    </div>
  );
}

export default function App() {
  useAlturaVisible();
  const [dentro, setDentro] = useState(() => !!auth.get());
  const [control, setControl] = useState<boolean | null>(null);
  useEffect(() => { void esAppControl().then(setControl); }, []);
  useEffect(() => {
    setOnUnauthorized(() => { auth.clear(); setDentro(false); });
  }, []);
  // Si este dispositivo aún usa el token maestro compartido, lo cambia por una sesión propia
  // (así sale en Ajustes → Dispositivos, se le puede echar y caduca como las demás).
  useEffect(() => {
    if (!dentro || MOCK) return;
    api.canjearSesion().then((r) => { if (r.token) { auth.set(r.token); void pasarTokenAlMovil(); } }).catch(() => {});
  }, [dentro]);
  return (
    <>
      {control === null ? null : !dentro ? <Login control={control} onOk={() => setDentro(true)} /> : control ? <ControlApp /> : <Principal />}
      <Toasts />
      <Visor />
      <AvisoActualizacion />
    </>
  );
}
