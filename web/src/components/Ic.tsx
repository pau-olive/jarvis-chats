// Iconos de línea propios (SVG, currentColor) para Ajustes: menú, equipos y capacidades de Jarvis.
// Sustituyen a los emojis. Trazo fino coherente con el resto de la app.
import type { ReactNode } from 'react';

const P: Record<string, ReactNode> = {
  // menú
  uso: <><path d="M5 20v-6" /><path d="M12 20V5" /><path d="M19 20v-9" /><path d="M3 20h18" /></>,
  dispositivos: <><path d="M12 3l7 3v5c0 4.5-3 7.6-7 9-4-1.4-7-4.5-7-9V6l7-3z" /><path d="M9 12l2 2 4-4" /></>,
  avisos: <><path d="M18 8a6 6 0 10-12 0c0 7-3 9-3 9h18s-3-2-3-9z" /><path d="M13.7 21a2 2 0 01-3.4 0" /></>,
  movil: <><rect x="6" y="2.5" width="12" height="19" rx="2.5" /><path d="M10.5 18.5h3" /></>,
  app: <><path d="M12 3v12" /><path d="M8 11l4 4 4-4" /><path d="M5 20h14" /></>,
  sesion: <><path d="M15 4h3a2 2 0 012 2v12a2 2 0 01-2 2h-3" /><path d="M10 17l5-5-5-5" /><path d="M15 12H3" /></>,
  // tipos de equipo
  pc: <><rect x="3" y="4.5" width="18" height="12" rx="1.5" /><path d="M9 20h6" /><path d="M12 16.5V20" /></>,
  // capacidades PC
  pantalla: <><path d="M2 12s3.6-6.5 10-6.5S22 12 22 12s-3.6 6.5-10 6.5S2 12 2 12z" /><circle cx="12" cy="12" r="2.6" /></>,
  ventanas: <><rect x="3" y="4.5" width="18" height="15" rx="2" /><path d="M3 9h18" /><path d="M6.5 6.75h.01" /></>,
  comandos: <><rect x="3" y="4.5" width="18" height="15" rx="2" /><path d="M7 10l3 2.5-3 2.5" /><path d="M12.5 15.5h4.5" /></>,
  navegador: <><circle cx="12" cy="12" r="9" /><path d="M3 12h18" /><path d="M12 3c3 2.6 3 15.4 0 18M12 3c-3 2.6-3 15.4 0 18" /></>,
  archivos: <><path d="M3 7a2 2 0 012-2h3.5l2 2H19a2 2 0 012 2v8a2 2 0 01-2 2H5a2 2 0 01-2-2V7z" /></>,
  // capacidades móvil
  tocar: <><path d="M5 3l14.5 6.8-6.1 1.8-1.8 6.2L5 3z" /></>,
  whatsapp: <><path d="M20.5 11.5a8 8 0 01-11.6 7.1L4 20.5l1.9-4.8A8 8 0 1120.5 11.5z" /></>,
  sms: <><path d="M4 4.5h16a1 1 0 011 1v8a1 1 0 01-1 1H9l-4 3.5V14.5H4a1 1 0 01-1-1v-8a1 1 0 011-1z" /><path d="M8 9.5h.01M12 9.5h.01M16 9.5h.01" /></>,
  llamadas: <><path d="M6 3l3 .8 1 4-2 1.8a12 12 0 005.4 5.4l1.8-2 4 1 .8 3a1.8 1.8 0 01-2 2A16.5 16.5 0 014 5a1.8 1.8 0 012-2z" /></>,
  contactos: <><circle cx="12" cy="9" r="3.5" /><path d="M5 20a7 7 0 0114 0" /></>,
  calendario: <><rect x="3.5" y="5" width="17" height="15" rx="2" /><path d="M3.5 9.5h17" /><path d="M8 3v4M16 3v4" /></>,
  ubicacion: <><path d="M12 21.5s6.5-6 6.5-11.5a6.5 6.5 0 10-13 0C5.5 15.5 12 21.5 12 21.5z" /><circle cx="12" cy="10" r="2.4" /></>,
  fotos: <><rect x="3" y="5" width="18" height="14" rx="2" /><circle cx="8.5" cy="10" r="1.6" /><path d="M21 16l-5-5-6 6" /></>,
  // otros
  mas: <><path d="M12 5v14M5 12h14" /></>,
};

export function Ic({ n, size = 20 }: { n: string; size?: number }) {
  const d = P[n];
  if (!d) return null;
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      {d}
    </svg>
  );
}
