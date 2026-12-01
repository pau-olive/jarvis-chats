import { useEffect, useRef, useState } from 'react';
import type { Part, Question } from '../../../shared/types';
import { api, type Decision } from '../api';
import { vibrar } from '../util';
import { Inline } from './Inline';
import { verShell } from './Shells';
import { abrirSubagente } from './Subagentes';
import {
  IcAlert, IcBulb, IcCheck, IcChevron, IcEdit, IcFile, IcGlobe, IcList, IcQuestion, IcSearch, IcShield, IcShieldCheck, IcShieldX, IcTerminal, IcTool,
} from './Icons';

type ToolPart = Extract<Part, { type: 'tool' }>;
type PermPart = Extract<Part, { type: 'permission' }>;
type QPart = Extract<Part, { type: 'question' }>;

/* ---------- Texto que se revela suave durante el streaming ---------- */
export function useSmooth(text: string, activo: boolean): string {
  const [n, setN] = useState(text.length);
  const ref = useRef({ n: text.length, raf: 0 });
  const objetivo = useRef(text.length);
  objetivo.current = text.length;
  useEffect(() => {
    if (!activo) { ref.current.n = text.length; setN(text.length); return; }
    const tick = () => {
      const falta = objetivo.current - ref.current.n;
      if (falta > 0) {
        ref.current.n += Math.max(1, Math.ceil(falta / 7));
        setN(ref.current.n);
      } else if (falta < 0) { ref.current.n = objetivo.current; setN(objetivo.current); }
      ref.current.raf = requestAnimationFrame(tick);
    };
    ref.current.raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(ref.current.raf);
  }, [activo]); // eslint-disable-line react-hooks/exhaustive-deps
  return activo ? text.slice(0, n) : text;
}

/* ---------- Pensamiento ---------- */
export function Thinking({ text, vivo }: { text: string; vivo: boolean }) {
  const [abierto, setAbierto] = useState(false);
  const t = useSmooth(text, vivo);
  return (
    <div className={`think ${abierto ? 'is-open' : ''}`}>
      <button type="button" className="row-btn" onClick={() => setAbierto(!abierto)} aria-expanded={abierto}>
        <IcBulb size={16} />
        <span className={vivo ? 'shimmer' : ''}>{vivo ? 'Pensando…' : 'Pensamiento'}</span>
        <IcChevron size={14} className="chev" />
      </button>
      <div className="collapse" data-open={abierto}>
        <div className="collapse-in"><div className="think-body">{t}</div></div>
      </div>
    </div>
  );
}

/* ---------- Herramientas ---------- */
function iconoTool(name: string) {
  const n = name.toLowerCase();
  if (/bash|shell|exec|command|terminal|run/.test(n)) return IcTerminal;
  if (/edit|write|patch|multiedit|apply/.test(n)) return IcEdit;
  if (/read|view|cat|open/.test(n)) return IcFile;
  if (/grep|glob|search|find|ls/.test(n)) return IcSearch;
  if (/web|fetch|url|browser/.test(n)) return IcGlobe;
  if (/todo|plan|task/.test(n)) return IcList;
  if (/question|ask/.test(n)) return IcQuestion;
  return IcTool;
}

function detalleInput(input: unknown): { cmd?: string; path?: string; json?: string } {
  if (input == null) return {};
  if (typeof input === 'string') return { cmd: input };
  if (typeof input === 'object') {
    const o = input as Record<string, unknown>;
    const cmd = o.command ?? o.cmd;
    if (typeof cmd === 'string' || Array.isArray(cmd)) return { cmd: Array.isArray(cmd) ? cmd.join(' ') : cmd };
    const path = o.file_path ?? o.path ?? o.url;
    const resto = Object.keys(o).filter((k) => !['file_path', 'path', 'url', 'content', 'old_string', 'new_string'].includes(k));
    let json: string | undefined;
    if (resto.length) {
      try { json = JSON.stringify(Object.fromEntries(resto.map((k) => [k, o[k]])), null, 2); } catch { /* */ }
      if (json && json.length > 2400) json = json.slice(0, 2400) + '\n…';
    }
    return { path: typeof path === 'string' ? path : undefined, json };
  }
  return { json: String(input) };
}

/** Shell en segundo plano: fila propia que abre su ventana (estado, tiempo y salida en directo) */
function ShellRow({ p }: { p: ToolPart }) {
  const sh = p.shell!;
  const i = (p.input ?? {}) as Record<string, unknown>;
  const desc = typeof i.description === 'string' && i.description.trim() ? i.description : (typeof i.command === 'string' ? i.command.split('\n')[0] : p.title);
  const corre = sh.state === 'running';
  const mal = sh.state === 'failed' || (sh.exitCode != null && sh.exitCode !== 0);
  const estado = corre ? (sh.kind === 'monitor' ? 'Vigilando en segundo plano' : 'En segundo plano')
    : `${sh.state === 'completed' ? 'Terminada' : sh.state === 'failed' ? 'Falló' : 'Parada'}${sh.exitCode != null ? ` · código ${sh.exitCode}` : ''}`;
  return (
    <div className={`tool tool--${p.status}`}>
      <button type="button" className="row-btn tool-row sh-row" onClick={() => verShell(sh.taskId)} aria-label="Ver la shell en segundo plano">
        <span className="tool-ic"><IcTerminal size={14} /></span>
        <span className={`tool-title ${corre ? 'shimmer' : ''}`}>{desc}</span>
        <span className={`sh-chip ${corre ? 'is-run' : mal ? 'is-err' : ''}`}>{corre && <span className="sh-punto" />}{estado}</span>
        <IcChevron size={14} className="chev" />
      </button>
    </div>
  );
}

function ToolRow({ p }: { p: ToolPart }) {
  if (p.shell) return <ShellRow p={p} />;
  return <ToolRowNormal p={p} />;
}

function ToolRowNormal({ p }: { p: ToolPart }) {
  const [abierto, setAbierto] = useState(false);
  const Ic = iconoTool(p.name);
  const d = abierto ? detalleInput(p.input) : {};
  const tieneDetalle = p.output != null || p.input != null || !!p.steps?.length;
  const ultimo = p.status === 'running' && p.steps?.length ? p.steps[p.steps.length - 1] : undefined;
  return (
    <div className={`tool ${abierto ? 'is-open' : ''} tool--${p.status}`}>
      <button type="button" className="row-btn tool-row" onClick={() => tieneDetalle && setAbierto(!abierto)} aria-expanded={abierto}>
        <span className="tool-ic"><Ic size={14} /></span>
        <span className={`tool-title ${p.status === 'running' ? 'shimmer' : ''}`}><Inline text={p.title || p.name} /></span>
        <span className="tool-state">
          {p.status === 'running' ? <span className="spin" /> : p.status === 'error' ? <IcAlert size={15} /> : null}
        </span>
        {tieneDetalle && <IcChevron size={14} className="chev" />}
      </button>
      {ultimo && !abierto && <div className="sub-now"><Inline text={ultimo.kind === 'tool' ? ultimo.title : ultimo.title.split('\n')[0]} /></div>}
      <div className="collapse" data-open={abierto}>
        <div className="collapse-in">
          {abierto && (
            <div className="tool-detail">
              {d.cmd && <pre className="mono-box"><span className="prompt">$ </span>{d.cmd}</pre>}
              {d.path && <div className="tool-path"><IcFile size={13} />{d.path}</div>}
              {d.json && <pre className="mono-box">{d.json}</pre>}
              {!!p.steps?.length && (
                <ol className="sub-steps" aria-label="Lo que ha hecho el subagente">
                  {p.steps.map((st, i) => (
                    <li key={st.id ?? i} className={`sub-step sub-step--${st.kind} ${st.status ? `is-${st.status}` : ''}`}>
                      {st.kind === 'tool'
                        ? <><span className="sub-dot">{st.status === 'running' ? <span className="spin" /> : st.status === 'error' ? <IcAlert size={13} /> : '•'}</span><Inline text={st.title} /></>
                        : <span className="sub-txt">{st.kind === 'msg' ? `→ ${st.from === 'pau' ? 'Tú' : 'Claude'}: ${st.title}` : st.title}</span>}
                    </li>
                  ))}
                </ol>
              )}
              {p.agentId && (
                <button type="button" className="sa-abrir" onClick={() => abrirSubagente(p.toolId)}>Abrir el subagente y escribirle</button>
              )}
              {p.output != null && p.output !== '' && (
                <pre className={`mono-box out ${p.status === 'error' ? 'is-err' : ''}`}>{p.output}</pre>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

export function ToolGroup({ tools }: { tools: ToolPart[] }) {
  const corriendo = tools.some((t) => t.status === 'running');
  const plegable = tools.length >= 4 && !corriendo;
  const [abierto, setAbierto] = useState(false);
  if (plegable && !abierto) {
    const errores = tools.filter((t) => t.status === 'error').length;
    return (
      <div className="tools">
        <button type="button" className="row-btn tool-row tool-sum" onClick={() => setAbierto(true)}>
          <span className="tool-ic"><IcTool size={14} /></span>
          <span className="tool-title">
            {tools.length} acciones
            <span className="tool-sum-sub"> · {tools.slice(0, 2).map((t) => (t.title || t.name).replace(/`/g, '')).join(', ')}{tools.length > 2 ? '…' : ''}</span>
          </span>
          <span className="tool-state">{errores > 0 && <span className="err-count">{errores}</span>}</span>
          <IcChevron size={14} className="chev" />
        </button>
      </div>
    );
  }
  return (
    <div className="tools">
      {tools.map((t) => <ToolRow key={t.toolId} p={t} />)}
      {plegable && <button type="button" className="tools-fold" onClick={() => setAbierto(false)}>Ocultar acciones</button>}
    </div>
  );
}

/* ---------- Permisos ---------- */
function Diff({ text }: { text: string }) {
  return (
    <pre className="diff">
      {text.split('\n').map((l, i) => {
        const c = l.startsWith('+++') || l.startsWith('---') ? 'f' : l.startsWith('+') ? 'a' : l.startsWith('-') ? 'd' : l.startsWith('@@') ? 'h' : '';
        return <span key={i} className={`dl ${c}`}>{l || ' '}{'\n'}</span>;
      })}
    </pre>
  );
}

export function PermissionCard({ p, chatId }: { p: PermPart; chatId: string }) {
  const [enviando, setEnviando] = useState<Decision | null>(null);
  const [err, setErr] = useState('');
  if (p.status !== 'pending') {
    const ok = p.status === 'allowed';
    return (
      <div className={`perm-done ${ok ? 'ok' : 'no'}`}>
        <span className="tool-ic">{ok ? <IcShieldCheck size={14} /> : <IcShieldX size={14} />}</span>
        <span className="tool-title"><span className="perm-done-l">{ok ? 'Permitido' : 'Denegado'}</span> · <Inline text={p.title} /></span>
      </div>
    );
  }
  const decidir = async (d: Decision) => {
    vibrar(); setEnviando(d); setErr('');
    try { await api.permission(chatId, p.requestId, d); } catch (e) { setErr((e as Error).message); setEnviando(null); }
  };
  return (
    <div className="card perm">
      <div className="card-head">
        <span className="card-ic"><IcShield size={17} /></span>
        <div className="card-titles">
          <div className="card-kicker">Necesita tu permiso · {p.tool}</div>
          <div className="card-title"><Inline text={p.title} /></div>
        </div>
      </div>
      {p.detail && <pre className="mono-box">{p.detail}</pre>}
      {p.diff && <Diff text={p.diff} />}
      {err && <div className="card-err">{err}</div>}
      <div className="perm-actions">
        <button type="button" className="btn btn-primary" disabled={!!enviando} onClick={() => decidir('allow')}>
          {enviando === 'allow' ? <span className="spin spin--inv" /> : 'Permitir'}
        </button>
        <button type="button" className="btn btn-soft" disabled={!!enviando} onClick={() => decidir('allow_always')}>
          {enviando === 'allow_always' ? <span className="spin" /> : 'Permitir siempre'}
        </button>
        <button type="button" className="btn btn-ghost" disabled={!!enviando} onClick={() => decidir('deny')}>
          {enviando === 'deny' ? <span className="spin" /> : 'Denegar'}
        </button>
      </div>
    </div>
  );
}

/* ---------- Preguntas ---------- */
function respuestaDe(q: Question, sel: string[], otra: string): string {
  const l = [...sel];
  if (otra.trim()) l.push(otra.trim());
  return q.multiSelect ? l.join(', ') : l[0] ?? '';
}

export function QuestionCard({ p, chatId }: { p: QPart; chatId: string }) {
  const n = p.questions.length;
  const [sel, setSel] = useState<string[][]>(() => p.questions.map(() => []));
  const [otra, setOtra] = useState<string[]>(() => p.questions.map(() => ''));
  const [otraActiva, setOtraActiva] = useState<boolean[]>(() => p.questions.map(() => false));
  const [enviando, setEnviando] = useState(false);
  const [err, setErr] = useState('');
  const respondida = p.status === 'answered';
  const directa = n === 1 && !p.questions[0].multiSelect;

  const enviar = async (selX = sel, otraX = otra) => {
    const answers: Record<string, string> = {};
    p.questions.forEach((q, i) => { answers[q.question] = respuestaDe(q, selX[i], otraActiva[i] || !q.multiSelect ? otraX[i] : ''); });
    if (Object.values(answers).some((a) => !a)) return;
    vibrar(); setEnviando(true); setErr('');
    try { await api.answer(chatId, p.requestId, answers); } catch (e) { setErr((e as Error).message); setEnviando(false); }
  };

  const elegir = (qi: number, label: string) => {
    if (respondida || enviando) return;
    const q = p.questions[qi];
    const nuevo = sel.map((s, i) => {
      if (i !== qi) return s;
      if (q.multiSelect) return s.includes(label) ? s.filter((x) => x !== label) : [...s, label];
      return [label];
    });
    setSel(nuevo);
    if (!q.multiSelect) {
      const o = otra.slice(); o[qi] = ''; setOtra(o);
      const a = otraActiva.slice(); a[qi] = false; setOtraActiva(a);
      if (directa) void enviar(nuevo, o);
    }
  };

  const completa = p.questions.every((q, i) => sel[i].length > 0 || otra[i].trim());
  const marcadas = (qi: number): string[] => {
    if (!respondida) return sel[qi];
    const a = p.answers?.[p.questions[qi].question] ?? '';
    const opts = p.questions[qi].options.map((o) => o.label);
    if (opts.includes(a)) return [a];
    return p.questions[qi].multiSelect ? a.split(', ') : [a];
  };

  return (
    <div className={`card question ${respondida ? 'is-answered' : ''}`}>
      {p.questions.map((q, qi) => {
        const m = marcadas(qi);
        const libre = respondida ? m.filter((x) => x && !q.options.some((o) => o.label === x)).join(', ') : '';
        return (
          <div key={qi} className="q" role="group" aria-label={q.question}>
            <div className="q-top">
              {q.header && <span className="q-chip">{q.header}</span>}
              {q.multiSelect && !respondida && <span className="q-hint">Puedes elegir varias</span>}
              {respondida && qi === 0 && <span className="q-done"><IcCheck size={13} /> Respondida</span>}
            </div>
            <div className="q-text">{q.question}</div>
            <div className="q-opts" role={q.multiSelect ? 'group' : 'radiogroup'}>
              {q.options.map((o) => {
                const on = m.includes(o.label);
                return (
                  <button
                    key={o.label}
                    type="button"
                    role={q.multiSelect ? 'checkbox' : 'radio'}
                    aria-checked={on}
                    disabled={respondida || enviando}
                    className={`q-opt ${on ? 'is-on' : ''}`}
                    onClick={() => elegir(qi, o.label)}
                  >
                    <span className={`q-mark ${q.multiSelect ? 'sq' : ''}`}>{on && <IcCheck size={12} />}</span>
                    <span className="q-opt-txt">
                      <span className="q-label">{o.label}</span>
                      {o.description && <span className="q-desc">{o.description}</span>}
                    </span>
                    {enviando && !respondida && directa && on && <span className="spin" />}
                  </button>
                );
              })}
              {respondida ? (
                libre && (
                  <div className="q-opt is-on" aria-checked>
                    <span className="q-mark"><IcCheck size={12} /></span>
                    <span className="q-opt-txt"><span className="q-desc">Otra respuesta</span><span className="q-label">{libre}</span></span>
                  </div>
                )
              ) : (
                <label className={`q-other ${otra[qi].trim() ? 'is-on' : ''}`}>
                  <span className={`q-mark ${q.multiSelect ? 'sq' : ''}`}>{otra[qi].trim() && <IcCheck size={12} />}</span>
                  <input
                    value={otra[qi]}
                    placeholder="Otra respuesta…"
                    disabled={enviando}
                    onChange={(e) => {
                      const o = otra.slice(); o[qi] = e.target.value; setOtra(o);
                      const a = otraActiva.slice(); a[qi] = !!e.target.value.trim(); setOtraActiva(a);
                      if (!q.multiSelect && e.target.value.trim()) { const s = sel.slice(); s[qi] = []; setSel(s); }
                    }}
                    onKeyDown={(e) => { if (e.key === 'Enter' && completa) { e.preventDefault(); void enviar(); } }}
                  />
                </label>
              )}
            </div>
          </div>
        );
      })}
      {err && <div className="card-err">{err}</div>}
      {!respondida && (!directa || otra[0].trim()) && (
        <div className="q-foot">
          <button type="button" className="btn btn-primary" disabled={!completa || enviando} onClick={() => enviar()}>
            {enviando && !respondida ? <span className="spin spin--inv" /> : n > 1 ? 'Enviar respuestas' : 'Enviar'}
          </button>
        </div>
      )}
    </div>
  );
}

export function ErrorPart({ text }: { text: string }) {
  return (
    <div className="err-part">
      <IcAlert size={17} />
      <div>{text}</div>
    </div>
  );
}
