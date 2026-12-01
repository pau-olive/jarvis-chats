import type { AgentKind, AgentTarget, ChatActivity, ChatSummary } from '../../shared/types';
import { API_BASE } from './config';
import { auth } from './api';

/** URL completa de un adjunto (imagen) servido por la API: el <img> no manda Authorization, así que va por querystring. */
export function urlAdjunto(url: string): string {
  if (!url) return url;
  if (/[?&]s=/.test(url)) return `${API_BASE}${url}`;      // URL con firma propia (la pone el servidor): se abre SIN el token maestro
  const sep = url.includes('?') ? '&' : '?';
  return `${API_BASE}${url}${sep}token=${encodeURIComponent(auth.get() ?? '')}`;
}

/** En la APK un enlace de descarga normal no baja nada: se le pide al sistema que abra la URL (el navegador la descarga). */
export function abrirNativo(url: string): boolean {
  const c = (window as unknown as { Capacitor?: { isNativePlatform?: () => boolean; PluginHeaders?: { name: string }[]; nativePromise?: (p: string, m: string, o: unknown) => Promise<unknown> } }).Capacitor;
  if (!c?.isNativePlatform?.() || !c.nativePromise || !c.PluginHeaders?.some((h) => h.name === 'Actualizador')) return false;
  void c.nativePromise('Actualizador', 'abrir', { url }).catch(() => window.open(url, '_blank'));
  return true;
}

/** Enlace invisible con `download`: la descarga de toda la vida, con el nombre del archivo. */
function enlaceDescarga(url: string, name: string) {
  const a = document.createElement('a');
  a.href = url; a.download = name; a.rel = 'noreferrer';
  document.body.appendChild(a); a.click(); a.remove();
}

const mismoOrigen = (url: string) => { try { return new URL(url, location.href).origin === location.origin; } catch { return false; } };

/** Descarga un adjunto desde un botón (el visor), con el mismo apaño que los enlaces en la APK.
 *  Si el archivo vive en otro origen (la APK habla con el servidor de casa), `download` se ignora:
 *  se trae el archivo y se guarda como blob para que conserve su nombre. */
export function descargar(url: string, name: string) {
  // los adjuntos del servidor se sirven con el id interno de nombre (uuid.jpg) y Content-Disposition manda sobre
  // `download`: ?n= le dice al servidor con qué nombre entregarlo
  try {
    const u = new URL(url, location.href);
    if (/\/api\/chats\/[^/]+\/attachments\//.test(u.pathname) && !u.searchParams.has('n') && name) { u.searchParams.set('n', name); url = u.href; }
  } catch { /* URL rara: tal cual */ }
  if (url.startsWith('blob:')) { enlaceDescarga(url, name); return; }   // p. ej. un archivo sacado de un zip en el visor
  if (abrirNativo(url)) return;
  if (mismoOrigen(url)) { enlaceDescarga(url, name); return; }
  void (async () => {
    try {
      const r = await fetch(url);
      if (!r.ok) throw new Error(String(r.status));
      const u = URL.createObjectURL(await r.blob());
      enlaceDescarga(u, name);
      setTimeout(() => URL.revokeObjectURL(u), 60_000);
    } catch { enlaceDescarga(url, name); }
  })();
}

/** Copia la imagen al portapapeles (el portapapeles solo admite PNG: lo demás se repinta en un canvas).
 *  Devuelve false si el navegador no deja (Firefox, http sin seguro…), para avisar sin romper nada. */
export async function copiarImagen(url: string): Promise<boolean> {
  const CI = (window as unknown as { ClipboardItem?: typeof ClipboardItem }).ClipboardItem;
  if (!CI || !navigator.clipboard?.write) return false;
  const png = async (): Promise<Blob> => {
    const r = await fetch(url);
    if (!r.ok) throw new Error(String(r.status));
    const b = await r.blob();
    if (b.type === 'image/png') return b;
    const bm = await createImageBitmap(b);
    const c = document.createElement('canvas');
    c.width = bm.width; c.height = bm.height;
    c.getContext('2d')?.drawImage(bm, 0, 0);
    bm.close();
    return await new Promise<Blob>((ok, mal) => c.toBlob((x) => (x ? ok(x) : mal(new Error('canvas'))), 'image/png'));
  };
  try {
    // el ClipboardItem se crea con la promesa (Safari exige que sea en el mismo gesto del usuario)
    await navigator.clipboard.write([new CI({ 'image/png': png() })]);
    return true;
  } catch { return false; }
}

export function kindOf(agent: string | undefined, agents: AgentTarget[]): AgentKind {
  const t = agents.find((a) => a.id === agent);
  if (t) return t.kind;
  const k = (agent ?? '').split(':')[0];
  return (['claude', 'codex', 'opencode', 'jarvis'].includes(k) ? k : 'claude') as AgentKind;
}

export function modelLabel(agent: string | undefined, model: string | undefined, agents: AgentTarget[]): string | undefined {
  const t = agents.find((a) => a.id === agent);
  if (!t) return model;
  if (!t.models.length) return undefined;
  const m = t.models.find((x) => x.id === model) ?? t.models.find((x) => x.default);
  return m?.label ?? model;
}

/** Partes de la etiqueta del selector de agente/modelo: «Claude · info · Opus 5.5».
 *  `agente` es lo único que se puede recortar si no cabe; cuenta y modelo se ven siempre enteros. */
export interface PartesEtiqueta { agente: string; cuenta?: string; modelo?: string }
export function partesEtiqueta(agent: string | undefined, model: string | undefined, agents: AgentTarget[], agentLabel?: string): PartesEtiqueta {
  const t = agents.find((a) => a.id === agent);
  const label = t?.label ?? agentLabel ?? '';
  const kind = t?.kind ?? kindOf(agent, agents);
  const modelo = modelLabel(agent, model, agents);
  if (kind === 'claude') {
    // «Claude · personal» (label del servidor) o, si aún no han llegado los agentes, el id «claude:personal»
    const cuenta = label.split('·')[1]?.trim() || (agent?.startsWith('claude:') ? agent.slice(7) : undefined);
    return { agente: 'Claude', cuenta, modelo };
  }
  return { agente: label || (kind === 'jarvis' ? 'Jarvis' : kind), modelo };
}
export function textoEtiqueta(p: PartesEtiqueta): string {
  return [p.agente, p.cuenta, p.modelo].filter(Boolean).join(' · ');
}

const DIA = 86_400_000;
function inicioDia(t: number) { const d = new Date(t); d.setHours(0, 0, 0, 0); return d.getTime(); }

export function grupoFecha(t: number, ahora = Date.now()): string {
  const hoy = inicioDia(ahora);
  if (t >= hoy) return 'Hoy';
  if (t >= hoy - DIA) return 'Ayer';
  if (t >= hoy - 7 * DIA) return 'Últimos 7 días';
  return 'Antes';
}

export function horaCorta(t: number, ahora = Date.now()): string {
  const d = new Date(t);
  const hoy = inicioDia(ahora);
  if (t >= hoy) return d.toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' });
  if (t >= hoy - DIA) return 'Ayer';
  if (t >= hoy - 6 * DIA) return d.toLocaleDateString('es-ES', { weekday: 'short' }).replace('.', '');
  const mismoAño = d.getFullYear() === new Date(ahora).getFullYear();
  return d.toLocaleDateString('es-ES', mismoAño ? { day: 'numeric', month: 'short' } : { day: 'numeric', month: 'short', year: '2-digit' }).replace('.', '');
}

export function saludo(): string {
  const h = new Date().getHours();
  if (h >= 6 && h < 14) return 'Buenos días, Pau';
  if (h >= 14 && h < 21) return 'Buenas tardes, Pau';
  return 'Buenas noches, Pau';
}

export type Fila =
  | { k: 'h'; label: string; key: string }
  | { k: 'c'; chat: ChatSummary; key: string }
  | { k: 'more'; key: string };

export function filasAgrupadas(chats: ChatSummary[], conGrupos: boolean, hayMas: boolean): Fila[] {
  const out: Fila[] = [];
  let ultimo = '';
  for (const c of chats) {
    if (conGrupos) {
      const g = grupoFecha(c.updatedAt);
      if (g !== ultimo) { out.push({ k: 'h', label: g, key: `h-${g}` }); ultimo = g; }
    }
    out.push({ k: 'c', chat: c, key: c.id });
  }
  if (hayMas) out.push({ k: 'more', key: 'more' });
  return out;
}

export const esMovilTactil = () => typeof window !== 'undefined' && window.matchMedia('(pointer: coarse)').matches;
/** Teléfono o tableta de verdad (teclado en pantalla: Intro = nueva línea). En un PC o portátil, aunque tenga pantalla
 *  táctil (pointer: coarse), Intro envía y Mayús+Intro baja de línea. */
export const esTelefono = () => typeof navigator !== 'undefined' && /Android|iPhone|iPad|iPod/i.test(navigator.userAgent) && !/Electron\//.test(navigator.userAgent);

export function vibrar(ms = 8) { try { navigator.vibrate?.(ms); } catch { /* */ } }

export async function copiar(texto: string): Promise<boolean> {
  try { await navigator.clipboard.writeText(texto); return true; } catch { /* */ }
  try {
    const ta = document.createElement('textarea');
    ta.value = texto; ta.style.position = 'fixed'; ta.style.opacity = '0';
    document.body.appendChild(ta); ta.select();
    const ok = document.execCommand('copy'); ta.remove(); return ok;
  } catch { return false; }
}

/**
 * Actividad visible de un chat. El status manda para working/waiting (llega al instante por chat.status);
 * si el status ya no está ocupado pero el resumen aún dice working/waiting, se trata como «abierta» hasta el chat.upsert.
 */
export function actividad(c: Pick<ChatSummary, 'status' | 'activity'>): ChatActivity {
  if (c.status === 'running' || c.status === 'waking_model') return 'working';
  if (c.status === 'waiting_permission' || c.status === 'waiting_answer') return 'waiting';
  if (c.activity === 'working' || c.activity === 'waiting') return 'open';
  return c.activity ?? 'none';
}

const ORDEN_ACT: Record<ChatActivity, number> = { waiting: 0, working: 1, elsewhere: 2, open: 2, none: 3 };
export const ordenActividad = (a: ChatActivity) => ORDEN_ACT[a];

/** Origen corto para la lista (minimalista): «PC», «Servidor», «App». */
/** «En el portátil», «En el PC principal», «En el servidor»… a partir del dispositivo (o de la pista de actividad). */
export function enDispositivo(origin: string | undefined, hint?: string): string {
  const o = /servidor/i.test(hint ?? '') ? 'Servidor' : (hint ?? '').split(' · ')[0] || origin || '';
  if (/port[aá]til/i.test(o)) return 'En el portátil';
  if (/pc principal/i.test(o)) return 'En el PC principal';
  if (/servidor/i.test(o)) return 'En el servidor';
  return o ? `En ${o}` : 'En otro dispositivo';
}

export function origenCorto(origin: string): string {
  return origin.replace(/\s*\(sincronizada\)/i, '').trim();
}

/** Peso legible de una conversación: «820 KB», «2,3 MB». */
export function peso(bytes: number | undefined): string {
  if (!bytes && bytes !== 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(bytes < 10 * 1024 * 1024 ? 1 : 0).replace('.', ',')} MB`;
}

/** Nombre de la IA para el «Responde a …» del cuadro de texto. */
export function nombreIA(kind?: string): string {
  return kind === 'claude' ? 'Claude' : kind === 'codex' ? 'Codex' : kind === 'opencode' ? 'tu IA local' : 'Jarvis';
}
