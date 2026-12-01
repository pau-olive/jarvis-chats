/** Puerta de entrada al visor a pantalla completa (Visor.tsx lo monta y escucha).
 *  Está en su propio módulo para que Markdown.tsx y MessageView.tsx puedan abrirlo sin importar el visor entero. */
import type { ReactNode } from 'react';
import { IcAmpliar } from './Icons';

export type Cosa =
  | { k: 'img'; url: string; name: string }
  | { k: 'doc'; url: string; name: string; mime?: string; size?: number }
  | { k: 'codigo'; name: string; code: string; lang?: string }
  | { k: 'nodo'; name: string; nodo: ReactNode };

export const EV_VISOR = 'jc-visor';
export function abrirVisor(c: Cosa) { window.dispatchEvent(new CustomEvent<Cosa>(EV_VISOR, { detail: c })); }

/** 19/11/2026 (Pau: «como en Claude y ChatGPT … que se abran a la derecha»): un documento se abre en el
 *  PANEL LATERAL del chat si el chat está en escritorio y hay sitio (ChatView escucha EV_PANEL y marca
 *  `atendido`). Si nadie lo atiende (móvil, ventana estrecha) se abre el visor a pantalla completa. */
export type DocAbrir = { url: string; name: string; mime?: string; size?: number };
export const EV_PANEL = 'jc-panel-doc';
export function abrirDoc(d: DocAbrir) {
  const det = { doc: d, atendido: false };
  window.dispatchEvent(new CustomEvent(EV_PANEL, { detail: det }));
  if (!det.atendido) abrirVisor({ k: 'doc', ...d });
}

/** Botón «ampliar» de los bloques de código largos y las tablas anchas. */
export function BotonAmpliar({ onClick, titulo = 'Ampliar' }: { onClick: () => void; titulo?: string }) {
  return (
    <button type="button" className="ampliar-btn" onClick={onClick} aria-label={titulo} title={titulo}>
      <IcAmpliar size={14} /><span>Ampliar</span>
    </button>
  );
}

/** URL para «Abrir en una pestaña»: con ver=1 el servidor enseña el PDF en el visor del navegador y el
 *  texto como texto, en vez de descargarlo. Devuelve null si el tipo no se puede ver en el navegador
 *  (Word, Excel, zip…): ahí el botón no se enseña. */
export function urlEnPestana(url: string, name: string): string | null {
  const ext = (/\.([a-z0-9]{1,6})$/i.exec(name)?.[1] ?? '').toLowerCase();
  const ok = /^(pdf|png|jpe?g|gif|webp|bmp|ipynb|json|txt|md|csv|tsv|py|js|ts|tsx|jsx|sh|sql|ya?ml|toml|log|tex|ini|cfg|xml|html?|css|svg)$/.test(ext);
  if (!ok) return null;
  return `${url}${url.includes('?') ? '&' : '?'}ver=1`;
}
