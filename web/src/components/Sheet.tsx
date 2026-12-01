import { useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useCapa } from '../atras';

/** Hoja inferior en móvil, diálogo centrado en escritorio. */
export function Sheet({ open, onClose, title, children, className }: { open: boolean; onClose: () => void; title?: string; children: ReactNode; className?: string }) {
  const [montada, setMontada] = useState(open);
  const [visible, setVisible] = useState(false);
  const panel = useRef<HTMLDivElement>(null);
  const drag = useRef<{ y: number; dy: number } | null>(null);

  // el «atrás» del móvil la cierra (como el Esc y el fondo); ver atras.ts
  useCapa(open, onClose);

  useEffect(() => {
    if (open) {
      setMontada(true);
      const r = requestAnimationFrame(() => requestAnimationFrame(() => setVisible(true)));
      return () => cancelAnimationFrame(r);
    }
    setVisible(false);
    const t = setTimeout(() => setMontada(false), 260);
    return () => clearTimeout(t);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [open, onClose]);

  if (!montada) return null;
  // Siempre en <body> (portal): si la hoja se abre desde una cabecera (p. ej. el medidor del servidor), en la app de Windows
  // heredaría el «-webkit-app-region: drag» de la barra de título y no se podría desplazar ni hacer clic dentro.
  return createPortal(
    <div className={`sheet-layer ${visible ? 'is-visible' : ''}`} role="dialog" aria-modal="true" aria-label={title}>
      <div className="sheet-backdrop" onClick={onClose} />
      <div className={`sheet ${className ?? ''}`} ref={panel}>
        <div
          className="sheet-grab"
          onPointerDown={(e) => { drag.current = { y: e.clientY, dy: 0 }; (e.target as HTMLElement).setPointerCapture(e.pointerId); }}
          onPointerMove={(e) => {
            if (!drag.current || !panel.current) return;
            drag.current.dy = Math.max(0, e.clientY - drag.current.y);
            panel.current.style.transform = `translateY(${drag.current.dy}px)`;
            panel.current.style.transition = 'none';
          }}
          onPointerUp={() => {
            if (!drag.current || !panel.current) return;
            panel.current.style.transition = '';
            panel.current.style.transform = '';
            if (drag.current.dy > 90) onClose();
            drag.current = null;
          }}
        >
          <span />
        </div>
        {title && <div className="sheet-title">{title}</div>}
        <div className="sheet-body">{children}</div>
      </div>
    </div>,
    document.body,
  );
}
