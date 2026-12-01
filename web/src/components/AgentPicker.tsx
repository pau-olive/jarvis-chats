import { useEffect } from 'react';
import type { AgentTarget } from '../../../shared/types';
import { AgentIcon, IcCheck } from './Icons';
import { Sheet } from './Sheet';
import { UsoChips, sinCupo5h } from './Uso';
import { useStore } from '../store';
import { textoEtiqueta, type PartesEtiqueta } from '../util';

/**
 * Etiqueta del selector: «Claude · info · Opus 5.5». Si no cabe se recorta SOLO el nombre del agente;
 * la cuenta y el modelo nunca (Pau, 13/11).
 */
export function EtiquetaSelector({ p, className = '' }: { p: PartesEtiqueta; className?: string }) {
  const fijo = [p.cuenta, p.modelo].filter(Boolean).join(' · ');
  return (
    <span className={`etq ${className}`} title={textoEtiqueta(p)}>
      {/* en el DOM va primero lo fijo: con row-reverse + wrap, si no cabe todo, salta (y se oculta) el agente */}
      {fijo && <span className="etq-fijo">{fijo}</span>}
      <span className="etq-ag">{p.agente}{fijo ? '\u00a0·\u00a0' : ''}</span>
    </span>
  );
}

const SUB: Record<string, string> = {
  claude: 'Claude Code',
  codex: 'Codex · tu suscripción de ChatGPT',
  opencode: 'Modelos en tu PC y en el ASUS',
  jarvis: 'Tu asistente · el mismo chat que Telegram',
};

export function defaultModel(t: AgentTarget | undefined): string | undefined {
  return t?.models.find((m) => m.default)?.id ?? t?.models[0]?.id;
}

/**
 * Selector de destino y modelo. Con `soloModelo` solo deja cambiar el modelo
 * (dentro de un chat ya creado no se puede cambiar de agente).
 */
export function AgentPicker({
  open, onClose, agents, agent, model, onChange, soloModelo = false,
}: {
  open: boolean; onClose: () => void; agents: AgentTarget[]; agent: string; model?: string;
  onChange: (agent: string, model?: string) => void; soloModelo?: boolean;
}) {
  const actual = agents.find((a) => a.id === agent);
  const modeloActual = model ?? defaultModel(actual);
  // uso de las cuentas de Claude: se pide al abrir el selector (el servidor lo tiene en caché 2 min)
  const uso = useStore((s) => s.uso);
  useEffect(() => { if (open) void useStore.getState().cargarUso(); }, [open]);
  const cuentaDe = (a: AgentTarget) => (a.kind === 'claude' ? a.id.split(':')[1] ?? '' : '');
  return (
    <Sheet open={open} onClose={onClose} title={soloModelo ? 'Modelo' : 'Con quién hablas'}>
      {!soloModelo && (
        <div className="pick-list">
          {agents.map((a) => {
            const on = a.id === agent;
            const cuenta = a.kind === 'claude' ? a.label.split('·')[1]?.trim() : undefined;
            const u = a.kind === 'claude' ? uso[cuentaDe(a)] : undefined;
            return (
              <button key={a.id} type="button" className={`pick ${on ? 'is-on' : ''} ${sinCupo5h(u) ? 'sin-cupo' : ''}`} onClick={() => onChange(a.id, defaultModel(a))}>
                <AgentIcon kind={a.kind} size={36} />
                <span className="pick-txt">
                  <span className="pick-l">{a.kind === 'claude' ? 'Claude' : a.label}{cuenta && <span className="pick-acc">{cuenta}</span>}</span>
                  <span className="pick-d">{sinCupo5h(u) ? 'Sin cupo de 5 h ahora mismo' : SUB[a.kind]}</span>
                  {a.kind === 'claude' && <UsoChips info={u} className="pick-uso" />}
                </span>
                <span className="pick-check">{on && <IcCheck size={18} />}</span>
              </button>
            );
          })}
        </div>
      )}
      {actual && actual.models.length > 0 && (
        <>
          {!soloModelo && <div className="pick-sec">Modelo</div>}
          {soloModelo && (
            <div className="pick-ctx"><AgentIcon kind={actual.kind} size={22} /> {actual.label}</div>
          )}
          {soloModelo && actual.kind === 'claude' && agents.filter((a) => a.kind === 'claude').length > 1 && (
            <>
              <div className="pick-sec">Cuenta</div>
              <div className="seg-list">
                {agents.filter((a) => a.kind === 'claude').map((a) => {
                  const on = a.id === actual.id;
                  const u = uso[cuentaDe(a)];
                  return (
                    <button key={a.id} type="button" className={`seg seg-cta ${on ? 'is-on' : ''} ${sinCupo5h(u) ? 'sin-cupo' : ''}`} onClick={() => { if (!on) onChange(a.id, modeloActual); onClose(); }}>
                      <span className="seg-l">
                        {a.label.split('·')[1]?.trim() ?? a.label}
                        <span className="pick-check">{on && <IcCheck size={18} />}</span>
                      </span>
                      <UsoChips info={u} />
                    </button>
                  );
                })}
              </div>
              <div className="pick-sec">Modelo</div>
            </>
          )}
          <div className="seg-list">
            {actual.models.map((m) => {
              const on = m.id === modeloActual;
              return (
                <button key={m.id} type="button" className={`seg ${on ? 'is-on' : ''}`} onClick={() => { onChange(actual.id, m.id); onClose(); }}>
                  <span className="seg-l">{m.label}{m.default && !/defecto/i.test(m.label) && <span className="seg-def">por defecto</span>}</span>
                  <span className="pick-check">{on && <IcCheck size={18} />}</span>
                </button>
              );
            })}
          </div>
        </>
      )}
      {!soloModelo && actual && actual.models.length === 0 && (
        <div className="pick-note">Jarvis usa su propio modelo; no hay que elegir nada.</div>
      )}
      {!soloModelo && (
        <button type="button" className="btn btn-primary btn-block sheet-ok" onClick={onClose}>Listo</button>
      )}
    </Sheet>
  );
}
