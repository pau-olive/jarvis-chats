import { memo, useState } from 'react';
import type { Message, MsgMetrics, Part } from '../../../shared/types';
import { abrirNativo, descargar, peso, urlAdjunto } from '../util';
import { CopyButton, Markdown } from './Markdown';
import { IcDown, IcPencil } from './Icons';
import { abrirDoc, abrirVisor } from './visorApi';
import { DocBadge, extension } from './docTipo';
import { sePuedeVer } from '../formatos/tipos';
import { leerMensajeASubagente } from '../../../shared/subagentes';
import { ErrorPart, PermissionCard, QuestionCard, Thinking, ToolGroup, useSmooth } from './Parts';

// ---- Documento que pasa la IA (o Pau): tarjeta con etiqueta del tipo, nombre entero (hasta 2 líneas),
//      tipo y peso, y botón de descarga. Si se puede previsualizar, al tocarla se abre el visor a
//      pantalla completa; si no, se descarga como siempre. (19/11/2026: antes era un chip de 220 px
//      que cortaba el nombre y encogía el icono hasta dejarlo en un punto.) ----
type DocPart = Extract<Part, { type: 'document' }>;

function DocCuerpo({ d }: { d: DocPart }) {
  const ext = extension(d.name);
  const meta = [ext ? ext.toUpperCase() : 'Archivo', peso(d.size)].filter(Boolean).join(' · ');
  return (
    <>
      <DocBadge name={d.name} />
      <span className="doc-card-txt">
        <span className="doc-card-name" title={d.name}>{d.name}</span>
        <span className="doc-card-meta">{meta}</span>
      </span>
    </>
  );
}

function DocumentChip({ d }: { d: DocPart }) {
  const href = urlAdjunto(d.url);
  const ver = sePuedeVer(d.name, d.mime, d.size);
  return (
    <div className="doc-card">
      {ver ? (
        <button type="button" className="doc-card-main" onClick={() => abrirDoc({ url: href, name: d.name, mime: d.mime, size: d.size })} aria-label={`Ver ${d.name}`}>
          <DocCuerpo d={d} />
        </button>
      ) : (
        <a className="doc-card-main" href={href} target="_blank" rel="noreferrer" download={d.name} onClick={(e) => { if (abrirNativo(href)) e.preventDefault(); }}>
          <DocCuerpo d={d} />
        </a>
      )}
      <button type="button" className="doc-card-bajar" aria-label={`Descargar ${d.name}`} title="Descargar" onClick={() => descargar(href, d.name)}><IcDown size={16} /></button>
    </div>
  );
}

/** Imagen dentro de un mensaje: al tocarla se abre a pantalla completa (data-visor la mete en la galería del chat). */
function ImagenMsg({ url, name }: { url: string; name: string }) {
  return <img className="msg-img" src={url} alt={name} loading="lazy" data-visor="" onClick={() => abrirVisor({ k: 'img', url, name })} />;
}

type ToolPart = Extract<Part, { type: 'tool' }>;
type Bloque = { k: 'part'; part: Part; i: number } | { k: 'tools'; tools: ToolPart[]; i: number } | { k: 'docs'; docs: DocPart[]; i: number };

function bloques(parts: Part[]): Bloque[] {
  const out: Bloque[] = [];
  parts.forEach((p, i) => {
    const prev = out[out.length - 1];
    if (p.type === 'tool') {
      if (prev && prev.k === 'tools') prev.tools.push(p);
      else out.push({ k: 'tools', tools: [p], i });
    } else if (p.type === 'document') {
      if (prev && prev.k === 'docs') prev.docs.push(p);
      else out.push({ k: 'docs', docs: [p], i });
    } else out.push({ k: 'part', part: p, i });
  });
  return out;
}

function TextoVivo({ text, vivo }: { text: string; vivo: boolean }) {
  const t = useSmooth(text, vivo);
  return <Markdown text={t} />;
}

/** Mensaje del usuario: tocarlo enseña Copiar / Editar; si está en cola (Claude trabajando), lo dice. */
function MensajeUsuario({ m, onEdit }: { m: Message; onEdit?: (id: string) => void }) {
  const [acciones, setAcciones] = useState(false);
  const crudo = m.parts.map((p) => (p.type === 'text' ? p.text : '')).join('\n');
  // mensaje escrito a un subagente desde su tarjeta: se ve «→ Subagente X» y el texto, no la instrucción para Claude
  const sub = leerMensajeASubagente(crudo);
  const txt = sub ? sub.texto : crudo;
  const imgs = m.parts.filter((p) => p.type === 'image') as Extract<Part, { type: 'image' }>[];
  const docs = m.parts.filter((p): p is DocPart => p.type === 'document');
  const local = m.id.startsWith('local-');
  return (
    <div className={`msg msg-user ${local ? 'is-local' : ''} ${m.queued ? 'is-queued' : ''}`} data-mid={m.id}>
      {imgs.length > 0 && (
        <div className="msg-imgs">
          {imgs.map((im, i) => <ImagenMsg key={i} url={urlAdjunto(im.url)} name={im.name} />)}
        </div>
      )}
      {docs.length > 0 && (
        <div className="msg-docs">{docs.map((d, i) => <DocumentChip key={i} d={d} />)}</div>
      )}
      {sub && <div className="msg-para-sub">→ Subagente <b>{sub.descripcion}</b></div>}
      {txt && <div className={`bubble ${sub ? 'bubble-sub' : ''}`} onClick={() => !local && setAcciones((a) => !a)}>{txt}</div>}
      {m.queued && <div className="msg-cola">En cola · lo leerá en cuanto pueda</div>}
      {acciones && !m.queued && (
        <div className="msg-acciones">
          <CopyButton text={txt} />
          {onEdit && !sub && (
            <button type="button" className="copy-btn" onClick={() => { setAcciones(false); onEdit(m.id); }} aria-label="Editar mensaje">
              <IcPencil size={15} /> <span>Editar</span>
            </button>
          )}
        </div>
      )}
    </div>
  );
}

export const MessageView = memo(function MessageView({ m, chatId, vivo, onEdit }: { m: Message; chatId: string; vivo: boolean; onEdit?: (id: string) => void }) {
  if (m.role === 'user') return <MensajeUsuario m={m} onEdit={onEdit} />;
  if (m.role === 'system') {
    const txt = m.parts.map((p) => ('text' in p ? p.text : '')).join(' ');
    return <div className="msg msg-system" data-mid={m.id}>{txt}</div>;
  }
  const bs = bloques(m.parts);
  const ultimo = m.parts.length - 1;
  const textoTotal = m.parts.filter((p) => p.type === 'text').map((p) => (p as { text: string }).text).join('\n\n').trim();
  return (
    <div className="msg msg-asst" data-mid={m.id}>
      {bs.map((b) => {
        if (b.k === 'tools') return <ToolGroup key={`t${b.i}`} tools={b.tools} />;
        if (b.k === 'docs') return <div key={`d${b.i}`} className="msg-docs msg-docs--asst">{b.docs.map((d, j) => <DocumentChip key={j} d={d} />)}</div>;
        const p = b.part;
        const enVivo = vivo && b.i === ultimo;
        switch (p.type) {
          case 'text':
            return p.text ? <TextoVivo key={b.i} text={p.text} vivo={enVivo} /> : null;
          case 'thinking':
            return <Thinking key={b.i} text={p.text} vivo={enVivo} />;
          case 'permission':
            return <PermissionCard key={p.requestId} p={p} chatId={chatId} />;
          case 'question':
            return <QuestionCard key={p.requestId} p={p} chatId={chatId} />;
          case 'error':
            return <ErrorPart key={b.i} text={p.text} />;
          case 'image':
            return <div key={b.i} className="msg-imgs"><ImagenMsg url={urlAdjunto(p.url)} name={p.name} /></div>;
          default:
            return null;
        }
      })}
      {!vivo && textoTotal && m.parts[ultimo]?.type === 'text' && (
        <div className="msg-actions">
          <CopyButton text={textoTotal} label={false} className="ghost-ic" />
          {m.metrics && <Velocidad mt={m.metrics} />}
        </div>
      )}
      {!vivo && m.metrics && !(textoTotal && m.parts[ultimo]?.type === 'text') && <div className="msg-actions"><Velocidad mt={m.metrics} /></div>}
    </div>
  );
});

const num = new Intl.NumberFormat('es-ES');
function segs(x: number): string {
  if (x < 60) return `${x < 10 ? x.toFixed(1).replace('.', ',') : Math.round(x)} s`;
  const m = Math.floor(x / 60), s = Math.round(x % 60);
  return s ? `${m} min ${s} s` : `${m} min`;
}

/** «⚡ 42 tok/s · 1.234 tokens · 29 s» (≈ si los tokens son estimados por caracteres) */
function Velocidad({ mt }: { mt: MsgMetrics }) {
  const est = mt.estimado ? '≈' : '';
  const tps = mt.tokPerSec >= 100 ? Math.round(mt.tokPerSec) : Math.round(mt.tokPerSec * 10) / 10;
  const t = mt.totalSeconds ?? mt.genSeconds;
  const titulo = `${est ? 'Estimado por caracteres: el agente no da los tokens. ' : ''}${num.format(mt.outTokens)} tokens de salida en ${segs(mt.genSeconds)} escribiendo${mt.totalSeconds ? ` (${segs(mt.totalSeconds)} en total, con herramientas y lectura)` : ''}`;
  return (
    <span className="msg-velocidad" title={titulo}>
      ⚡ {est}{num.format(tps)} tok/s · {est}{num.format(mt.outTokens)} tokens · {segs(t)}
    </span>
  );
}
