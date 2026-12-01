import { useEffect } from 'react';
import type { LocalAi, SystemInfo, SystemProc } from '../../../shared/types';
import { useStore } from '../store';
import { gb, nivelRam, pctUso, swapLlena, tam, useSystem, type Nivel } from '../system';
import { kindOf } from '../util';
import { AgentIcon } from './Icons';
import { Sheet } from './Sheet';
import { StatusPill } from './ChatList';

const SONDEO_MS = 10_000;

/** Sondea /api/system mientras la app está visible. */
function useSondeo() {
  useEffect(() => {
    const { refresh } = useSystem.getState();
    let t: ReturnType<typeof setInterval> | undefined;
    const arrancar = () => { clearInterval(t); void refresh(); t = setInterval(() => void refresh(), SONDEO_MS); };
    const vis = () => { if (document.visibilityState === 'visible') arrancar(); else clearInterval(t); };
    arrancar();
    document.addEventListener('visibilitychange', vis);
    return () => { clearInterval(t); document.removeEventListener('visibilitychange', vis); };
  }, []);
}

function Anillo({ p, nivel, size = 20 }: { p: number; nivel: Nivel | 'none'; size?: number }) {
  const r = 7.5, c = 2 * Math.PI * r;
  return (
    <svg className={`sysm-ring sysm--${nivel}`} width={size} height={size} viewBox="0 0 20 20" aria-hidden>
      <circle cx="10" cy="10" r={r} className="sysm-ring-track" />
      <circle cx="10" cy="10" r={r} className="sysm-ring-val" strokeDasharray={c} strokeDashoffset={c * (1 - Math.min(1, Math.max(0, p)))} transform="rotate(-90 10 10)" />
    </svg>
  );
}

/** Indicador discreto para la cabecera de la lista: anillo + % + GB. Al tocarlo abre el detalle. */
export function SystemMeter() {
  useSondeo();
  const info = useSystem((s) => s.info);
  const setOpen = useSystem((s) => s.setOpen);
  const p = info ? pctUso(info) : 0;
  const nivel = info ? nivelRam(p) : 'none';
  return (
    <>
      <button
        type="button"
        className={`sysm sysm--${nivel}`}
        onClick={() => setOpen(true)}
        aria-label={info ? `RAM del servidor: ${Math.round(p * 100)} % en uso, ${gb(info.mem.available)} GB disponibles` : 'RAM del servidor'}
        title="RAM del servidor de casa"
      >
        <Anillo p={p} nivel={nivel} />
        <span className="sysm-pct">{info ? `${Math.round(p * 100)} %` : '—'}</span>
      </button>
      <SystemSheet />
    </>
  );
}

function Barra({ p, nivel }: { p: number; nivel: Nivel }) {
  return <div className={`sys-bar sysm--${nivel}`}><span style={{ width: `${Math.min(100, Math.max(0, p * 100)).toFixed(1)}%` }} /></div>;
}

function hace(t?: number): string {
  if (!t) return '';
  const m = Math.round((Date.now() - t) / 60000);
  if (m < 1) return 'activo ahora';
  if (m < 60) return `inactivo ${m} min`;
  const h = Math.floor(m / 60);
  return `inactivo ${h} h${m % 60 ? ` ${m % 60} min` : ''}`;
}

function FilaProc({ x, cerrando }: { x: SystemProc; cerrando: boolean }) {
  const agents = useStore((s) => s.agents);
  const stop = useSystem((s) => s.stop);
  return (
    <div className="sys-proc">
      <AgentIcon kind={kindOf(x.agent, agents)} size={30} />
      <div className="sys-proc-main">
        <div className="sys-proc-t">{x.title}</div>
        <div className="sys-proc-s">
          {x.busy ? <StatusPill status={x.status} /> : <span>{hace(x.lastActivity)}</span>}
          {x.agentLabel && <><span className="row-dot">·</span><span className="sys-proc-ag">{x.agentLabel}</span></>}
        </div>
      </div>
      <span className="sys-proc-ram">{tam(x.rss)}</span>
      <button
        type="button"
        className="sys-close"
        disabled={x.busy || cerrando}
        onClick={() => void stop([x.chatId])}
        title={x.busy ? 'Está trabajando: no se puede cerrar' : 'Cerrar el proceso (el chat se conserva)'}
      >
        {cerrando ? 'Cerrando…' : 'Cerrar'}
      </button>
    </div>
  );
}

function estadoIa(a: LocalAi): { t: string; c: string } {
  if (a.service === 'failed') return { t: 'Servicio caído', c: 'danger' };
  if (a.service === 'inactive') return { t: 'Servicio parado', c: 'muted' };
  if (a.loaded) return { t: 'Modelo cargado', c: 'ok' };
  return { t: 'Dormida · se despierta al usarla', c: 'muted' };
}

function Detalle({ info }: { info: SystemInfo }) {
  const closing = useSystem((s) => s.closing);
  const stop = useSystem((s) => s.stop);
  const p = pctUso(info);
  const nivel = nivelRam(p);
  const sp = info.swap.total ? info.swap.used / info.swap.total : 0;
  const swapNivel: Nivel = swapLlena(info) ? 'danger' : sp >= 0.6 ? 'warn' : 'ok';
  const inactivos = info.chats.filter((x) => !x.busy && !closing[x.chatId]);
  const carga = info.load[0] / Math.max(1, info.cpus);

  return (
    <div className="sys">
      <section className="sys-card">
        <div className="sys-row">
          <span className="sys-k">Memoria</span>
          <span className={`sys-big sysm-t--${nivel}`}>{Math.round(p * 100)} %</span>
        </div>
        <Barra p={p} nivel={nivel} />
        <div className="sys-sub">
          <span>{gb(info.mem.used)} de {gb(info.mem.total)} GB en uso</span>
          <span><b>{gb(info.mem.available)} GB</b> disponibles</span>
        </div>
        {nivel === 'danger' && <div className="sys-note sysm-t--danger">Queda poca memoria: cierra los chats que no uses.</div>}
      </section>

      <section className="sys-card">
        <div className="sys-row">
          <span className="sys-k">Swap</span>
          <span className={`sys-v sysm-t--${swapNivel}`}>{info.swap.total ? `${gb(info.swap.used)} de ${gb(info.swap.total)} GB` : 'Sin swap'}</span>
        </div>
        {info.swap.total > 0 && <Barra p={sp} nivel={swapNivel} />}
        {swapLlena(info) && <div className="sys-note sysm-t--danger">La swap está llena: el servidor irá lento.</div>}
        <div className="sys-sep" />
        <div className="sys-row">
          <span className="sys-k">Carga</span>
          <span className={`sys-v ${carga >= 1 ? 'sysm-t--danger' : carga >= 0.7 ? 'sysm-t--warn' : ''}`}>
            {info.load.map((l) => l.toLocaleString('es-ES', { minimumFractionDigits: 2, maximumFractionDigits: 2 })).join(' · ')}
            <span className="sys-dim"> / {info.cpus} núcleos</span>
          </span>
        </div>
      </section>

      <div className="sys-h">
        <span>Chats con proceso <span className="sys-dim">· {info.chats.length} · {tam(info.chatsRss)}</span></span>
        {inactivos.length > 1 && (
          <button type="button" className="sys-close sys-close--all" onClick={() => void stop(inactivos.map((x) => x.chatId))}>
            Cerrar inactivos ({inactivos.length})
          </button>
        )}
      </div>
      {info.chats.length ? (
        <div className="sys-list">
          {info.chats.map((x) => <FilaProc key={x.chatId} x={x} cerrando={!!closing[x.chatId]} />)}
        </div>
      ) : <div className="sys-empty">Ningún chat tiene el proceso abierto.</div>}
      <p className="sys-foot">Cerrar no borra el chat: el proceso se vuelve a abrir al escribir. Los que trabajan no se pueden cerrar.</p>

      <div className="sys-h"><span>IAs locales</span></div>
      <div className="sys-list">
        {info.ai.map((a) => {
          const e = estadoIa(a);
          return (
            <div className="sys-ai" key={a.id}>
              <span className={`sys-dot sys-dot--${e.c}`} />
              <span className="sys-ai-n">{a.label}</span>
              <span className={`sys-ai-e sysm-t--${e.c}`}>{e.t}</span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function SystemSheet() {
  const open = useSystem((s) => s.open);
  const setOpen = useSystem((s) => s.setOpen);
  const info = useSystem((s) => s.info);
  return (
    <Sheet open={open} onClose={() => setOpen(false)} title="Servidor de casa">
      {info ? <Detalle info={info} /> : <div className="sys-empty"><span className="spin" /></div>}
    </Sheet>
  );
}
