// Grupos de conversaciones: Personal / Trabajo.
import type { SVGProps } from 'react';
import type { ChatGroup } from '../../../shared/types';
import './grupos.css';

import type { FiltroGrupo } from '../store';
export type { FiltroGrupo };

export const NOMBRE_GRUPO: Record<ChatGroup, string> = { personal: 'Personal', trabajo: 'Trabajo' };
export const otroGrupo = (g: ChatGroup): ChatGroup => (g === 'trabajo' ? 'personal' : 'trabajo');

type P = SVGProps<SVGSVGElement> & { size?: number };
const base = ({ size = 20, ...p }: P) => ({
  width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
  strokeWidth: 1.8, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const, 'aria-hidden': true, ...p,
});
export const IcPersonal = (p: P) => <svg {...base(p)}><path d="M4 11.2 12 4.5l8 6.7" /><path d="M6 9.6V19a1 1 0 0 0 1 1h3.5v-5h3v5H17a1 1 0 0 0 1-1V9.6" /></svg>;
export const IcTrabajo = (p: P) => <svg {...base(p)}><rect x="3.5" y="7.5" width="17" height="12" rx="2.2" /><path d="M9 7.5V6a1.5 1.5 0 0 1 1.5-1.5h3A1.5 1.5 0 0 1 15 6v1.5M3.5 12.5h17" /></svg>;
export const IcoGrupo = ({ g, ...p }: P & { g: ChatGroup }) => (g === 'trabajo' ? <IcTrabajo {...p} /> : <IcPersonal {...p} />);

/** Selector segmentado. `conTodos` añade «Todos» (lista); sin él, sirve para elegir grupo (chat nuevo). */
export function SelectorGrupo<T extends FiltroGrupo>({ valor, onCambio, conTodos, compacto, etiqueta }: {
  valor: T; onCambio: (g: T) => void; conTodos?: boolean; compacto?: boolean; etiqueta: string;
}) {
  const ops = (conTodos ? ['todos', 'personal', 'trabajo'] : ['personal', 'trabajo']) as T[];
  const i = Math.max(0, ops.indexOf(valor));
  return (
    <div className={`gseg ${compacto ? 'gseg--sm' : ''}`} role="tablist" aria-label={etiqueta} style={{ ['--n' as string]: ops.length, ['--i' as string]: i }}>
      <span className="gseg-pill" aria-hidden />
      {ops.map((g) => (
        <button
          key={g}
          type="button"
          role="tab"
          aria-selected={g === valor}
          className={`gseg-it ${g === valor ? 'is-on' : ''}`}
          onClick={() => onCambio(g)}
        >
          {g !== 'todos' && <span className={`gdot gdot--${g}`} aria-hidden />}
          {g === 'todos' ? 'Todos' : NOMBRE_GRUPO[g as ChatGroup]}
        </button>
      ))}
    </div>
  );
}

/** Marca discreta del grupo en una fila de la lista. */
export function MarcaGrupo({ g }: { g: ChatGroup }) {
  return <span className={`row-grp row-grp--${g}`}><span className={`gdot gdot--${g}`} aria-hidden />{NOMBRE_GRUPO[g]}</span>;
}
