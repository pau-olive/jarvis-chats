import { useEffect, useRef, useState } from 'react';
import type { AgentKind, ChatGroup } from '../../../shared/types';
import { api } from '../api';
import { useStore } from '../store';
import { toast } from '../toast';
import { avisarSiRamBaja } from '../system';
import { partesEtiqueta, saludo } from '../util';
import { AgentPicker, defaultModel } from './AgentPicker';
import { Composer, type ComposerHandle } from './Composer';
import { IcBack, Mark } from './Icons';
import { SelectorGrupo } from './Grupo';
import { entregarAlChat, useSoltarArchivos, type ArchivoSuelto } from './SoltarArchivos';

const KEY = 'jc.destino';
const SUGERENCIAS: Record<AgentKind, string[]> = {
  claude: ['Revisa qué servicios del servidor están caídos', 'Explícame este error paso a paso', 'Prepárame un plan para hoy'],
  codex: ['Pasa los tests y arregla lo que falle', 'Revisa el último commit', 'Escribe un script para…'],
  opencode: ['Resume este texto', 'Escribe una función en Python que…', 'Tradúceme esto al inglés'],
  jarvis: ['¿Qué tengo mañana?', 'Recuérdame algo a las 18:00', '¿Qué correos importantes tengo?'],
};

/** Cada chat nuevo empieza SIEMPRE en Claude · info (Pau, 12/11): no se recuerda la última cuenta elegida. */
function leer(): { agent?: string; model?: string } {
  try { localStorage.removeItem(KEY); } catch { /* */ }
  return {};
}

export function NewChat({ movil, onBack, onCreated }: { movil: boolean; onBack: () => void; onCreated: (id: string) => void }) {
  const agents = useStore((s) => s.agents);
  const [sel, setSel] = useState<{ agent?: string; model?: string }>(leer);
  const [picker, setPicker] = useState(false);
  const [creando, setCreando] = useState(false);
  // nace en el grupo seleccionado en la lista (Personal o Trabajo); se puede cambiar antes de enviar
  const [grupo, setGrupo] = useState<ChatGroup>(() => { const g = useStore.getState().grupo; return g === 'todos' ? 'personal' : g; });
  const comp = useRef<ComposerHandle>(null);

  // La primera cuenta de Claude de la lista por defecto. Con la rotación de cuentas activa (Ajustes → Uso),
  // si está sin cupo se marca sola la siguiente con cupo (el servidor hace lo mismo al crear).
  const uso = useStore((s) => s.uso);
  const [rotar, setRotar] = useState(false);
  useEffect(() => { void useStore.getState().cargarUso(); api.rotacion().then((r) => setRotar(r.activa)).catch(() => {}); }, []);
  const agotada = (id: string) => !!uso[id.split(':')[1] ?? '']?.windows.some((w) => !w.sinDato && w.utilization >= 1 && (!w.resetsAt || w.resetsAt > Date.now()));
  const claudes = agents.filter((a) => a.kind === 'claude').map((a) => a.id)
    .filter((id, i, l) => l.indexOf(id) === i && agents.some((a) => a.id === id));
  const porDefecto = (rotar ? claudes.find((id) => !agotada(id)) : undefined) ?? claudes[0];
  const target = agents.find((a) => a.id === sel.agent) ?? agents.find((a) => a.id === porDefecto) ?? agents[0];
  const model = target && target.models.some((m) => m.id === sel.model) ? sel.model : defaultModel(target);
  // «Claude · personal · Opus 5.5»: cuenta y modelo siempre enteros
  const chip = !target ? 'Cargando…' : partesEtiqueta(target.id, model, agents);


  const crear = async (text: string) => {
    if (!target) return;
    setCreando(true);
    avisarSiRamBaja();
    try {
      const c = await api.createChat({ agent: target.id, model, text, group: grupo });
      const st = useStore.getState();
      st.upsertChat(c);
      if (!st.messages[c.id]) st.setMessages(c.id, [], false, 'replace');
      if (!useStore.getState().messages[c.id]?.items.some((m) => m.role === 'user')) {
        st.upsertMessage(c.id, { id: `local-${Date.now()}`, role: 'user', createdAt: Date.now(), parts: [{ type: 'text', text }] });
      }
      onCreated(c.id);
    } catch (e) {
      toast(`No se pudo crear el chat: ${(e as Error).message}`);
      comp.current?.setText(text);
    } finally { setCreando(false); }
  };

  // Archivos en un chat nuevo: aún no hay carpeta en el servidor donde subirlos, así que se crea YA el chat (sin mensaje,
  // no arranca la IA), se abre y su compositor recoge los archivos y lo escrito; Pau escribe y envía desde allí.
  const conArchivos = async (archivos: ArchivoSuelto[], texto: string) => {
    if (!target || creando) return;
    setCreando(true);
    try {
      const c = await api.createChat({ agent: target.id, model, group: grupo });
      const st = useStore.getState();
      st.upsertChat(c);
      if (!st.messages[c.id]) st.setMessages(c.id, [], false, 'replace');
      entregarAlChat(c.id, archivos, texto);
      onCreated(c.id);
    } catch (e) {
      toast(`No se pudo crear el chat: ${(e as Error).message}`);
    } finally { setCreando(false); }
  };
  // (pasa por el compositor para llevarse también lo que ya estuviera escrito)
  const soltar = useSoltarArchivos((a) => comp.current?.adjuntar(a), !!target && !creando);

  return (
    <section className="newchat" {...soltar.handlers}>
      {soltar.capa}
      {movil && (
        <header className="chat-head chat-head--plain">
          <button type="button" className="icon-btn" onClick={onBack} aria-label="Volver"><IcBack /></button>
          <span className="chat-title">Nuevo chat</span>
          <span className="icon-btn-sp" />
        </header>
      )}
      <div className="nc-center">
        <div className="nc-hero">
          <Mark size={movil ? 40 : 46} className="hero-mark" />
          <h1 className="nc-greet">{saludo()}</h1>
          <p className="nc-sub">¿En qué te ayudo hoy?</p>
          <div className="nc-grupo"><SelectorGrupo compacto valor={grupo} onCambio={setGrupo} etiqueta="Grupo del chat nuevo" /></div>
        </div>
        {!movil && (
          <div className="nc-composer">
            <Composer ref={comp} autoFocus disabled={creando || !target} kind={target?.kind} chipLabel={chip} onChip={() => setPicker(true)} onSend={crear} placeholder="¿Qué necesitas?" borradorId="nuevo" cargando={creando} onArchivosSinChat={(a, t) => void conArchivos(a, t)} />
          </div>
        )}
        {target && (
          <div className="nc-sugs">
            {SUGERENCIAS[target.kind].map((s) => (
              <button key={s} type="button" className="sug" onClick={() => comp.current?.setText(s)}>{s}</button>
            ))}
          </div>
        )}
      </div>
      {movil && (
        <div className="chat-foot">
          <Composer ref={comp} disabled={creando || !target} kind={target?.kind} chipLabel={chip} onChip={() => setPicker(true)} onSend={crear} placeholder="¿Qué necesitas?" borradorId="nuevo" cargando={creando} onArchivosSinChat={(a, t) => void conArchivos(a, t)} />
        </div>
      )}
      <AgentPicker open={picker} onClose={() => setPicker(false)} agents={agents} agent={target?.id ?? ''} model={model} onChange={(agent, m) => setSel({ agent, model: m })} />
    </section>
  );
}
