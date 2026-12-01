import { useState } from 'react';
import type { SVGProps } from 'react';
import type { AgentKind } from '../../../shared/types';

type P = SVGProps<SVGSVGElement> & { size?: number };
const base = ({ size = 20, ...p }: P) => ({
  width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
  strokeWidth: 1.8, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const, 'aria-hidden': true, ...p,
});

export const IcMeter = (p: P) => <svg {...base(p)}><path d="M4 18a8 8 0 1 1 16 0" /><path d="M12 18l4-5" /></svg>;
export const IcTrash = (p: P) => <svg {...base(p)}><path d="M4.5 7h15M10 3.5h4M6.5 7l.8 12a1.5 1.5 0 0 0 1.5 1.4h6.4a1.5 1.5 0 0 0 1.5-1.4l.8-12M10 11v6M14 11v6" /></svg>;
export const IcGear = (p: P) => <svg {...base(p)}><circle cx="12" cy="12" r="3.2" /><path d="M12 2.8v2.4M12 18.8v2.4M2.8 12h2.4M18.8 12h2.4M5.5 5.5l1.7 1.7M16.8 16.8l1.7 1.7M5.5 18.5l1.7-1.7M16.8 7.2l1.7-1.7" /></svg>;
export const IcSend = (p: P) => <svg {...base(p)} strokeWidth={2.2}><path d="M12 19V5M6 11l6-6 6 6" /></svg>;
export const IcStop = (p: P) => <svg {...base(p)}><rect x="7" y="7" width="10" height="10" rx="2.2" fill="currentColor" stroke="none" /></svg>;
export const IcBack = (p: P) => <svg {...base(p)}><path d="M15 5l-7 7 7 7" /></svg>;
export const IcChevron = (p: P) => <svg {...base(p)}><path d="M9 6l6 6-6 6" /></svg>;
export const IcChevronDown = (p: P) => <svg {...base(p)}><path d="M6 9l6 6 6-6" /></svg>;
export const IcDown = (p: P) => <svg {...base(p)}><path d="M12 5v14M6 13l6 6 6-6" /></svg>;
export const IcNew = (p: P) => <svg {...base(p)}><path d="M12 20h8" /><path d="M16.4 3.6a2 2 0 0 1 2.9 2.9L8 17.8l-4 1 1-4z" /></svg>;
export const IcSearch = (p: P) => <svg {...base(p)}><circle cx="11" cy="11" r="6.5" /><path d="M20 20l-4.2-4.2" /></svg>;
export const IcClose = (p: P) => <svg {...base(p)}><path d="M6 6l12 12M18 6L6 18" /></svg>;
export const IcCopy = (p: P) => <svg {...base(p)}><rect x="8.5" y="8.5" width="11" height="11" rx="2.5" /><path d="M15.5 8.5V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v7.5a2 2 0 0 0 2 2h2.5" /></svg>;
export const IcCheck = (p: P) => <svg {...base(p)} strokeWidth={2.2}><path d="M5 12.5l4.5 4.5L19 7.5" /></svg>;
export const IcX = (p: P) => <svg {...base(p)} strokeWidth={2.2}><path d="M7 7l10 10M17 7L7 17" /></svg>;
export const IcMore = (p: P) => <svg {...base(p)}><circle cx="5.5" cy="12" r="1.3" fill="currentColor" /><circle cx="12" cy="12" r="1.3" fill="currentColor" /><circle cx="18.5" cy="12" r="1.3" fill="currentColor" /></svg>;
export const IcArchive = (p: P) => <svg {...base(p)}><rect x="3.5" y="4.5" width="17" height="4.5" rx="1.2" /><path d="M5 9v9a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V9M10 13h4" /></svg>;
export const IcUnarchive = (p: P) => <svg {...base(p)}><rect x="3.5" y="4.5" width="17" height="4.5" rx="1.2" /><path d="M5 9v9a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V9M12 17.5v-5M9.5 14.5l2.5-2.5 2.5 2.5" /></svg>;
export const IcPin = (p: P) => <svg {...base(p)}><path d="M9 4h6M10 4v5.5L6.5 13.5h11L14 9.5V4M12 13.5V20" /></svg>;
export const IcPinOff = (p: P) => <svg {...base(p)}><path d="M9 4h6M10 4v5.5L6.5 13.5h11L14 9.5V4M12 13.5V20M4 4l16 16" /></svg>;
export const IcPencil = (p: P) => <svg {...base(p)}><path d="M16.4 3.6a2 2 0 0 1 2.9 2.9L8 17.8l-4 1 1-4z" /></svg>;
export const IcBulb = (p: P) => <svg {...base(p)}><path d="M9 18h6M10 21h4" /><path d="M12 3a6 6 0 0 0-3.6 10.8c.6.5 1 1.2 1 2V16h5.2v-.2c0-.8.4-1.5 1-2A6 6 0 0 0 12 3z" /></svg>;
export const IcTerminal = (p: P) => <svg {...base(p)}><path d="M5 7l4.5 5L5 17M12 17h7" /></svg>;
export const IcFile = (p: P) => <svg {...base(p)}><path d="M14 3.5H7a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8.5z" /><path d="M14 3.5v5h5" /></svg>;
export const IcEdit = (p: P) => <svg {...base(p)}><path d="M14 3.5H7a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-6" /><path d="M17.6 3.9a1.8 1.8 0 0 1 2.5 2.5L13 13.5l-3 .6.6-3z" /></svg>;
export const IcGlobe = (p: P) => <svg {...base(p)}><circle cx="12" cy="12" r="8.5" /><path d="M3.5 12h17M12 3.5c2.4 2.6 3.5 5.4 3.5 8.5s-1.1 5.9-3.5 8.5c-2.4-2.6-3.5-5.4-3.5-8.5S9.6 6.1 12 3.5z" /></svg>;
export const IcTool = (p: P) => <svg {...base(p)}><path d="M14.5 6.5a4 4 0 0 0-5.3 5.3L4 17v3h3l5.2-5.2a4 4 0 0 0 5.3-5.3l-2.6 2.6-2.4-.6-.6-2.4z" /></svg>;
export const IcList = (p: P) => <svg {...base(p)}><path d="M9 6h11M9 12h11M9 18h11M4.5 6h.01M4.5 12h.01M4.5 18h.01" /></svg>;
export const IcShield = (p: P) => <svg {...base(p)}><path d="M12 3.5l7 2.8v5.4c0 4.3-3 7.6-7 8.8-4-1.2-7-4.5-7-8.8V6.3z" /></svg>;
export const IcShieldCheck = (p: P) => <svg {...base(p)}><path d="M12 3.5l7 2.8v5.4c0 4.3-3 7.6-7 8.8-4-1.2-7-4.5-7-8.8V6.3z" /><path d="M9 12l2 2 4-4" /></svg>;
export const IcShieldX = (p: P) => <svg {...base(p)}><path d="M12 3.5l7 2.8v5.4c0 4.3-3 7.6-7 8.8-4-1.2-7-4.5-7-8.8V6.3z" /><path d="M9.8 9.8l4.4 4.4M14.2 9.8l-4.4 4.4" /></svg>;
export const IcAlert = (p: P) => <svg {...base(p)}><circle cx="12" cy="12" r="8.5" /><path d="M12 7.5v5M12 16.2v.1" /></svg>;
export const IcMonitor = (p: P) => <svg {...base(p)}><rect x="3" y="4.5" width="18" height="12" rx="2" /><path d="M9 20h6M12 16.5V20" /></svg>;
export const IcServer = (p: P) => <svg {...base(p)}><rect x="4" y="4" width="16" height="7" rx="2" /><rect x="4" y="13" width="16" height="7" rx="2" /><path d="M8 7.5h.01M8 16.5h.01" /></svg>;
export const IcPhone = (p: P) => <svg {...base(p)}><rect x="6.5" y="3" width="11" height="18" rx="2.5" /><path d="M11 17.5h2" /></svg>;
export const IcLock = (p: P) => <svg {...base(p)}><rect x="5" y="10.5" width="14" height="10" rx="2.5" /><path d="M8.5 10.5V8a3.5 3.5 0 0 1 7 0v2.5" /></svg>;
export const IcQuestion = (p: P) => <svg {...base(p)}><circle cx="12" cy="12" r="8.5" /><path d="M9.6 9.4a2.5 2.5 0 0 1 4.8.9c0 1.7-2.4 2.1-2.4 3.6M12 16.8v.1" /></svg>;
export const IcWifiOff = (p: P) => <svg {...base(p)}><path d="M4 4l16 16M8.5 16.5a5 5 0 0 1 7 0M5 13a10 10 0 0 1 4.4-2.5M19 13a10 10 0 0 0-2.3-1.7M2 9.5a15 15 0 0 1 4.2-2.7M22 9.5A15 15 0 0 0 11 5.6M12 20h.01" /></svg>;
/** Otro dispositivo: portátil con un móvil delante. */
export const IcDevices = (p: P) => <svg {...base(p)}><path d="M4 16.5V7a2 2 0 0 1 2-2h11a2 2 0 0 1 2 2v1.5" /><path d="M2.5 19.5h10" /><rect x="15" y="10.5" width="6.5" height="10" rx="1.6" /><path d="M17.7 18h1.1" /></svg>;
export const IcSun = (p: P) => <svg {...base(p)}><circle cx="12" cy="12" r="4" /><path d="M12 2.5v2M12 19.5v2M2.5 12h2M19.5 12h2M5.3 5.3l1.4 1.4M17.3 17.3l1.4 1.4M5.3 18.7l1.4-1.4M17.3 6.7l1.4-1.4" /></svg>;
/** Adjuntar imagen/documento (clip): botón del compositor. */
export const IcCamera = (p: P) => <svg {...base(p)}><path d="M4 8.5A2 2 0 0 1 6 6.5h1.8l1.4-2h5.6l1.4 2H18a2 2 0 0 1 2 2V17a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2z" /><circle cx="12" cy="12.5" r="3.4" /></svg>;
export const IcMic = (p: P) => <svg {...base(p)}><rect x="9" y="3" width="6" height="11" rx="3" /><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21" /></svg>;
export const IcAmpliar = (p: P) => <svg {...base(p)}><path d="M9 4.5H4.5V9M15 4.5h4.5V9M9 19.5H4.5V15M15 19.5h4.5V15" /></svg>;
export const IcMas = (p: P) => <svg {...base(p)}><path d="M12 6v12M6 12h12" /></svg>;
export const IcMenos = (p: P) => <svg {...base(p)}><path d="M6 12h12" /></svg>;
export const IcMover = (p: P) => <svg {...base(p)}><path d="M3.5 8.5a2 2 0 0 1 2-2H9l2 2.5h5.5a2 2 0 0 1 2 2v6.5a2 2 0 0 1-2 2H5.5a2 2 0 0 1-2-2z" /><path d="M9.5 14h5M12.5 11.5L15 14l-2.5 2.5" /></svg>;
export const IcSelAll = (p: P) => <svg {...base(p)}><rect x="4" y="4" width="16" height="16" rx="4" /><path d="M8 12.2l2.7 2.8L16 9.6" /></svg>;
export const IcPaperclip = (p: P) => <svg {...base(p)}><path d="M8 12.2l6.6-6.6a3.5 3.5 0 0 1 5 5l-8.1 8.1a5 5 0 0 1-7-7l7.3-7.3" /></svg>;

/** Una vuelta del arco de carga, en ms (tiene que coincidir con .mark--spin .mark-ring en styles.css, también en su regla de movimiento reducido). */
const VUELTA_MS = 1400;

/** Marca de Jarvis: J dentro de un anillo abierto. */
export function Mark({ size = 28, spin = false, className = '' }: { size?: number; spin?: boolean; className?: string }) {
  // Retraso negativo fijado al montar: el giro va en fase con el reloj de la página, así que si el indicador se vuelve a
  // montar (llega un evento, cambia el estado un instante) sigue donde iba en vez de empezar de cero, y todos van a la par.
  const [fase] = useState(() => `${-(performance.now() % VUELTA_MS)}ms`);
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" className={`mark ${spin ? 'mark--spin' : ''} ${className}`} aria-hidden>
      {/* anillo completo (logo); al cargar, anillo tenue + arco que gira */}
      <circle cx="16" cy="16" r="12.5" fill="none" stroke="currentColor" strokeWidth="2.4" opacity={spin ? 0.25 : 1} />
      {spin && <circle className="mark-ring" style={{ animationDelay: fase }} cx="16" cy="16" r="12.5" fill="none" stroke="currentColor" strokeWidth="2.4" strokeDasharray="24 54.5" strokeLinecap="round" />}
      <path d="M17.8 9.5v8.6a3.9 3.9 0 0 1-7.1 2.2" fill="none" stroke="currentColor" strokeWidth="2.7" strokeLinecap="round" />
    </svg>
  );
}

function AgentGlyph({ kind, size }: { kind: AgentKind; size: number }) {
  const p = { size };
  switch (kind) {
    case 'claude': // destello de cuatro puntas
      return <svg {...base(p)} strokeWidth={0}><path fill="currentColor" d="M12 2.8c.5 4.6 2.6 6.7 9.2 9.2-6.6 2.5-8.7 4.6-9.2 9.2-.5-4.6-2.6-6.7-9.2-9.2 6.6-2.5 8.7-4.6 9.2-9.2z" /></svg>;
    case 'codex':
      return <svg {...base(p)} strokeWidth={2}><path d="M8.5 7L4 12l4.5 5M15.5 7L20 12l-4.5 5M13.2 5.5l-2.4 13" /></svg>;
    case 'opencode':
      return <svg {...base(p)}><rect x="6.5" y="6.5" width="11" height="11" rx="2.2" /><path d="M10 2.8v3.7M14 2.8v3.7M10 17.5v3.7M14 17.5v3.7M2.8 10h3.7M2.8 14h3.7M17.5 10h3.7M17.5 14h3.7" /><rect x="10" y="10" width="4" height="4" rx=".8" fill="currentColor" stroke="none" /></svg>;
    default:
      return <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden><circle cx="16" cy="16" r="12" fill="none" stroke="currentColor" strokeWidth="2.6" /><path d="M17.8 9.5v8.6a3.9 3.9 0 0 1-7.1 2.2" fill="none" stroke="currentColor" strokeWidth="2.9" strokeLinecap="round" /></svg>;
  }
}

export function AgentIcon({ kind, size = 32 }: { kind: AgentKind | undefined; size?: number }) {
  const k = kind ?? 'claude';
  return (
    <span className={`agent-ic agent-ic--${k}`} style={{ width: size, height: size, borderRadius: size * 0.32 }}>
      <AgentGlyph kind={k} size={Math.round(size * 0.55)} />
    </span>
  );
}

export function OriginIcon({ origin, size = 12 }: { origin: string; size?: number }) {
  if (/pc|port[aá]til|principal/i.test(origin)) return <IcMonitor size={size} />;
  if (/servidor/i.test(origin)) return <IcServer size={size} />;
  return <IcPhone size={size} />;
}
/** ocultar un chat (ojo tachado) y dejar de ocultarlo (ojo) */
export const IcOcultar = (p: P) => <svg {...base(p)}><path d="M3 3l18 18M10.6 5.1A9.7 9.7 0 0 1 12 5c5.5 0 9 7 9 7a16 16 0 0 1-2.7 3.6M6.6 6.6C4.3 8.2 3 12 3 12s3.5 7 9 7c1.6 0 3-.4 4.3-1.1M9.9 9.9a3 3 0 0 0 4.2 4.2" /></svg>;
export const IcMostrar = (p: P) => <svg {...base(p)}><path d="M3 12s3.5-7 9-7 9 7 9 7-3.5 7-9 7-9-7-9-7z" /><circle cx="12" cy="12" r="3" /></svg>;
