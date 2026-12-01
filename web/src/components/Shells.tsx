import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { BgShell, Message, Part, ShellOutput } from '../../../shared/types';
import { api } from '../api';
import { toast } from '../toast';
import { Sheet } from './Sheet';
import { useCapa } from '../atras';
import { IcAlert, IcBack, IcCheck, IcChevron, IcChevronDown, IcStop, IcTerminal, Mark } from './Icons';

type ShellPart = Extract<Part, { type: 'tool' }> & { shell: BgShell };

/** Evento para abrir la ventana de shells desde la fila de la herramienta (con la shell ya elegida) */
export const VER_SHELL = 'jc-ver-shell';
export function verShell(taskId?: string) { window.dispatchEvent(new CustomEvent(VER_SHELL, { detail: taskId })); }

/** Shells en segundo plano de los últimos mensajes: las que siguen corriendo primero, luego las terminadas (más recientes arriba) */
export function shellsDe(items: Message[]): ShellPart[] {
  const todas: ShellPart[] = [];
  for (const m of items.slice(-40)) for (const p of m.parts) if (p.type === 'tool' && p.shell) todas.push(p as ShellPart);
  todas.reverse();
  return [...todas.filter((p) => p.shell.state === 'running'), ...todas.filter((p) => p.shell.state !== 'running')];
}

function datos(p: ShellPart): { desc?: string; cmd?: string } {
  const i = (p.input ?? {}) as Record<string, unknown>;
  return {
    desc: typeof i.description === 'string' && i.description.trim() ? i.description : undefined,
    cmd: typeof i.command === 'string' ? i.command : undefined,
  };
}

function titulo(p: ShellPart): string {
  const d = datos(p);
  return d.desc || d.cmd?.split('\n')[0] || p.title || (p.shell.kind === 'monitor' ? 'Monitor' : 'Shell');
}

function duracion(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} min ${s % 60 ? `${s % 60} s` : ''}`.trim();
  return `${Math.floor(m / 60)} h ${m % 60} min`;
}

/** Texto del estado: «Corriendo · 12 s», «Terminada · código 0 · 41 s», «Falló · código 3»… */
function estadoTxt(sh: BgShell, ahora: number): string {
  const t = duracion((sh.endedAt ?? ahora) - sh.startedAt);
  if (sh.state === 'running') return `${sh.kind === 'monitor' ? 'Vigilando' : 'Corriendo'} · ${t}`;
  const cod = sh.exitCode != null ? ` · código ${sh.exitCode}` : '';
  const que = sh.state === 'completed' ? 'Terminada' : sh.state === 'failed' ? 'Falló' : 'Parada';
  return sh.endedAt ? `${que}${cod} · ${t}` : `${que}${cod}`;
}

function useAhora(activo: boolean) {
  const [ahora, setAhora] = useState(Date.now());
  useEffect(() => {
    if (!activo) return;
    const t = setInterval(() => setAhora(Date.now()), 1000);
    return () => clearInterval(t);
  }, [activo]);
  return ahora;
}

function Estado({ sh, size = 15 }: { sh: BgShell; size?: number }) {
  if (sh.state === 'running') return <Mark size={size} spin />;
  if (sh.state === 'failed' || (sh.exitCode != null && sh.exitCode !== 0)) return <span className="sa-err"><IcAlert size={size} /></span>;
  if (sh.state === 'stopped') return <span className="sh-stop-ic"><IcStop size={size} /></span>;
  return <span className="sa-ok"><IcCheck size={size} /></span>;
}

/** Lista de shells en segundo plano del chat; al tocar una se ve su salida en directo */
export function Shells({ open, onClose, items, chatId, inicial }: { open: boolean; onClose: () => void; items: Message[]; chatId: string; inicial?: string | null }) {
  const [sel, setSel] = useState<string | null>(null);
  useEffect(() => { setSel(open ? inicial ?? null : null); }, [open, inicial]);
  const lista = shellsDe(items);
  const elegida = sel ? lista.find((p) => p.shell.taskId === sel) : undefined;
  // con una shell abierta, «atrás» vuelve a la lista de shells (y el siguiente cierra la hoja)
  const enMarcha = lista.filter((p) => p.shell.state === 'running').length;
  const ahora = useAhora(open && enMarcha > 0);
  useCapa(open && !!elegida, () => setSel(null));

  return (
    <Sheet open={open} onClose={onClose} title={elegida ? undefined : enMarcha ? `En segundo plano · ${enMarcha} en marcha` : 'En segundo plano'} className={elegida ? 'sheet-alta' : undefined}>
      {elegida ? <Vista p={elegida} chatId={chatId} onBack={() => setSel(null)} /> : lista.length === 0 ? (
        <div className="uso-note">No hay shells en segundo plano en este chat.</div>
      ) : (
        <div className="sa-lista">
          {lista.map((p) => {
            const d = datos(p);
            return (
              <button key={p.toolId} type="button" className={`sa-it ${p.shell.state === 'running' ? 'is-run' : ''}`} onClick={() => setSel(p.shell.taskId)}>
                <span className="sa-ic"><Estado sh={p.shell} /></span>
                <span className="sa-main">
                  <span className="sa-t">{titulo(p)}</span>
                  {d.desc && d.cmd && <span className="sa-s sh-cmd-1">{d.cmd.split('\n')[0]}</span>}
                  <span className="sa-m">{p.shell.kind === 'monitor' ? 'Monitor · ' : ''}{estadoTxt(p.shell, ahora)}</span>
                </span>
                <IcChevron size={15} />
              </button>
            );
          })}
        </div>
      )}
    </Sheet>
  );
}

/** Una shell: comando, estado y las últimas líneas de su salida (se refresca sola mientras corre) */
function Vista({ p, chatId, onBack }: { p: ShellPart; chatId: string; onBack: () => void }) {
  const d = datos(p);
  const sh = p.shell;
  const corriendo = sh.state === 'running';
  const ahora = useAhora(corriendo);
  const [verCmd, setVerCmd] = useState(false);
  const [out, setOut] = useState<ShellOutput | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [parando, setParando] = useState(false);
  const caja = useRef<HTMLPreElement>(null);
  const pegado = useRef(true);

  // salida: cada 2 s mientras corre; una vez más al terminar (lo último que escribió)
  useEffect(() => {
    let vivo = true;
    let t: ReturnType<typeof setTimeout> | undefined;
    const leer = async () => {
      try {
        const o = await api.shellOutput(chatId, sh.taskId);
        if (!vivo) return;
        setOut(o); setError(null);
      } catch (e) { if (vivo) setError((e as Error).message); }
      if (vivo && corriendo) t = setTimeout(leer, 2000);
    };
    void leer();
    return () => { vivo = false; if (t) clearTimeout(t); };
  }, [chatId, sh.taskId, corriendo]);

  // como un terminal: si estás abajo, sigue bajando con cada línea nueva; si has subido a leer, no te mueve
  useLayoutEffect(() => {
    const c = caja.current;
    if (c && pegado.current) c.scrollTop = c.scrollHeight;
  }, [out?.text]);

  const parar = async () => {
    setParando(true);
    try { await api.stopShell(chatId, sh.taskId); } catch (e) { toast((e as Error).message); setParando(false); }
  };

  const texto = out?.text.replace(/\n+$/, '') ?? '';

  return (
    <div className="sa-vista">
      <div className="sa-head">
        <button type="button" className="icon-btn" onClick={onBack} aria-label="Volver a la lista"><IcBack size={19} /></button>
        <div className="sa-head-t">
          <div className="sa-t">{titulo(p)}</div>
          <div className="sa-m">{sh.kind === 'monitor' ? 'Monitor · ' : ''}{estadoTxt(sh, ahora)}</div>
        </div>
        {corriendo
          ? <button type="button" className="sh-parar" onClick={() => void parar()} disabled={parando}>{parando ? <span className="spin" /> : <IcStop size={14} />} {parando ? 'Parando' : 'Parar'}</button>
          : <span className="sa-ic"><Estado sh={sh} size={17} /></span>}
      </div>

      {d.cmd && (
        <div className="sa-encargo">
          <button type="button" className="sa-encargo-b" onClick={() => setVerCmd(!verCmd)} aria-expanded={verCmd}>
            Comando {verCmd ? <IcChevronDown size={13} /> : <IcChevron size={13} />}
          </button>
          {verCmd ? <pre className="sh-cmd">{d.cmd}</pre> : <div className="sa-encargo-p sh-cmd-1">{d.cmd.split('\n')[0]}</div>}
        </div>
      )}

      {sh.summary && !corriendo && sh.summary !== d.desc && <div className={`sh-resumen ${sh.state === 'failed' ? 'is-err' : ''}`}>{sh.summary}</div>}

      <div className="sh-salida">
        <div className="sh-salida-t">
          <span>Salida</span>
          {corriendo && <span className="sh-vivo"><span className="sh-punto" /> en directo</span>}
          {out?.truncated && <span className="sh-nota">últimas líneas</span>}
        </div>
        {error ? <div className="sh-vacia">{error}</div>
          : !out ? <div className="sh-vacia"><span className="spin" /></div>
          : !out.found ? <div className="sh-vacia">La salida ya no está en el servidor (Claude Code la borra al cerrar la sesión).</div>
          : !texto ? <div className="sh-vacia">{corriendo ? 'Todavía no ha escrito nada…' : 'Sin salida.'}</div>
          : <pre ref={caja} className="sh-out" onScroll={(e) => { const c = e.currentTarget; pegado.current = c.scrollHeight - c.scrollTop - c.clientHeight < 40; }}>{texto}</pre>}
      </div>
    </div>
  );
}

/** Pastilla sobre el compositor: «1 shell en marcha · Ver» (como la de subagentes) */
export function ShellsPill({ n, onClick }: { n: number; onClick: () => void }) {
  return (
    <button type="button" className="bg-agents" onClick={onClick} aria-label="Ver las shells en segundo plano">
      <span className="sh-pill-ic"><IcTerminal size={15} /></span>
      <span className="bg-agents-t">{n === 1 ? '1 shell en segundo plano' : `${n} shells en segundo plano`}</span>
      <span className="bg-agents-ver">Ver</span>
    </button>
  );
}
