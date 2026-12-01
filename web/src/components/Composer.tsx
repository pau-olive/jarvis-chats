import { forwardRef, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import type { AgentKind, Message } from '../../../shared/types';
import { leerMensajeASubagente } from '../../../shared/subagentes';
import { api, type Attachment, type Comando, type UploadedDoc } from '../api';
import { toast } from '../toast';
import { esMovilTactil, esTelefono, peso, type PartesEtiqueta } from '../util';
import { EtiquetaSelector } from './AgentPicker';
import { archivosDelPegado, recogerEntrega, type ArchivoSuelto } from './SoltarArchivos';
import { AgentIcon, IcCamera, IcChevronDown, IcFile, IcMic, IcPaperclip, IcSend, IcStop, IcX, Mark } from './Icons';

export interface ComposerHandle {
  focus(): void; setText(t: string): void;
  /** archivos soltados en la vista del chat o pegados: imágenes como imagen (si el agente las ve) y el resto como archivo */
  adjuntar(a: ArchivoSuelto[]): void;
}

interface PendienteImg { file: File; preview: string }

// ---- Notas de voz: se graba con MediaRecorder, el servidor lo transcribe (faster-whisper) y se envía el TEXTO como mensaje ----
const VOZ_MAX_S = 10 * 60;            // tope de una nota: al llegar, se para y se envía sola
const vozSoportada = () => typeof window !== 'undefined' && typeof MediaRecorder !== 'undefined' && !!navigator.mediaDevices?.getUserMedia;
function mimeVoz(): string {
  for (const m of ['audio/webm;codecs=opus', 'audio/ogg;codecs=opus', 'audio/webm', 'audio/mp4']) {
    try { if (MediaRecorder.isTypeSupported(m)) return m; } catch { /* navegador viejo */ }
  }
  return '';
}
function errorMicro(e: unknown): string {
  const n = (e as { name?: string })?.name || '';
  if (n === 'NotAllowedError' || n === 'SecurityError' || n === 'PermissionDeniedError')
    return 'Sin permiso para el micrófono: actívalo en los ajustes (Permisos → Micrófono) y vuelve a probar';
  if (n === 'NotFoundError' || n === 'DevicesNotFoundError') return 'No se ha encontrado ningún micrófono';
  if (n === 'NotReadableError' || n === 'TrackStartError') return 'El micrófono está ocupado por otra app';
  return `No se pudo abrir el micrófono${(e as Error)?.message ? `: ${(e as Error).message}` : ''}`;
}
const mmss = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
type Voz = null | { fase: 'grabando'; inicio: number } | { fase: 'transcribiendo' };
// ---- Adjuntar documento (PDF / texto plano): solo tiene sentido con Claude, ver `allowDocs` ----
const DOC_ACCEPT = '*/*';      // cualquier archivo, de cualquier tamaño (subida en streaming)
interface PendingDoc { localId: string; file: File; ruta?: string; subiendo: boolean; error?: string; subido?: UploadedDoc; progreso?: number }
/** imágenes que van «como imagen» (la IA las ve): las que admite /upload, hasta 8 MB; las demás van como archivo */
const IMG_DIRECTA = /^image\/(png|jpeg|webp|gif)$/;
const IMG_MAX = 8 * 1024 * 1024;
const SUBIDAS_A_LA_VEZ = 4;   // al soltar una carpeta entera no se abren cientos de subidas de golpe

interface Props {
  placeholder?: string;
  running?: boolean;
  disabled?: boolean;
  kind?: AgentKind;
  /** etiqueta del selector de agente/modelo (con partes: cuenta y modelo nunca se recortan) */
  chipLabel?: string | PartesEtiqueta;
  onChip?: () => void;
  onSend: (text: string, attachments?: Attachment[], documents?: UploadedDoc[]) => void | Promise<void>;
  onStop?: () => void;
  autoFocus?: boolean;
  /** mostrar un giro en vez de la flecha mientras se crea/envía (p. ej. el primer mensaje de un chat nuevo) */
  cargando?: boolean;
  /** si se da, aparece el clip para adjuntar imágenes y se suben con esta función al enviar */
  onUpload?: (file: File) => Promise<Attachment>;
  /** permite adjuntar archivos de cualquier tipo (subida en streaming): hace falta que el chat ya exista (`chatId`) */
  allowDocs?: boolean;
  chatId?: string;
  /** dónde guardar el borrador (lo escrito sin enviar): id del chat o 'nuevo'. Se recupera al volver */
  borradorId?: string;
  /** chat nuevo (sin chatId aún): qué hacer con archivos soltados/pegados/elegidos (crear el chat y pasárselos) */
  onArchivosSinChat?: (a: ArchivoSuelto[], texto: string) => void;
  /** mensajes que Pau ya ha enviado en este chat, del más antiguo al más reciente (↑/↓ los recuperan, solo escritorio) */
  historial?: string[];
  /** comandos de barra del chat: al escribir «/» sale el desplegable con su descripción, como en Claude Code */
  comandos?: Comando[];
}

// ---- Comandos de barra: desplegable al escribir «/» ----
const TIPO_COMANDO: Record<Comando['tipo'], string> = { jarvis: 'Jarvis', claude: '', skill: 'Skill' };
/** comandos que encajan con lo escrito tras la «/»: primero los que empiezan así (nombre y alias), luego los que lo contienen */
function filtrarComandos(lista: Comando[], q: string): Comando[] {
  const b = q.toLowerCase();
  if (!b) return lista;
  const empieza = lista.filter((c) => c.name.toLowerCase().startsWith(b));
  const alias = lista.filter((c) => !empieza.includes(c) && c.aliases?.some((a) => a.toLowerCase().startsWith(b)));
  const contiene = lista.filter((c) => !empieza.includes(c) && !alias.includes(c) && c.name.toLowerCase().includes(b));
  return [...empieza, ...alias, ...contiene];
}

// ---- Historial con las flechas, como en la terminal de Claude Code ----
const ETIQUETA_EQUIPO = /^\s*\[Le hablo desde:[^\]\n]*\]\s*/;
/** textos de los mensajes de usuario (sin la etiqueta «[Le hablo desde: …]» ni los mensajes a subagentes), sin repetidos seguidos */
export function historialDeUsuario(items: Message[]): string[] {
  const out: string[] = [];
  for (const m of items) {
    if (m.role !== 'user') continue;
    const raw = m.parts.filter((p) => p.type === 'text').map((p) => (p as { text: string }).text).join('\n\n');
    if (!raw.trim() || leerMensajeASubagente(raw)) continue;
    const t = raw.replace(ETIQUETA_EQUIPO, '').trim();
    if (t && out[out.length - 1] !== t) out.push(t);
  }
  return out;
}
/** lo enviado en esta sesión por chat (cubre lo que no llega a la vista: /btw, /usage, envíos fallidos…) */
const enviadosSesion = new Map<string, string[]>();

const BORRADOR = 'jc-borrador:';
export function leerBorrador(id: string): string {
  try { return localStorage.getItem(BORRADOR + id) ?? ''; } catch { return ''; }
}
function guardarBorrador(id: string, t: string) {
  const antes = leerBorrador(id);
  try { if (t.trim()) localStorage.setItem(BORRADOR + id, t); else localStorage.removeItem(BORRADOR + id); } catch { /* sin almacenamiento: no pasa nada */ }
  // la lista solo se repinta si cambia «hay borrador» o su primera línea
  if (antes.trim().split('\n')[0] !== t.trim().split('\n')[0]) window.dispatchEvent(new CustomEvent('jc-borrador', { detail: id }));
}
/** primera línea del borrador de un chat, al día (para la lista) */
export function useBorrador(id: string): string {
  const [b, setB] = useState(() => leerBorrador(id).trim().split('\n')[0]);
  useEffect(() => {
    const f = (e: Event) => { if ((e as CustomEvent).detail === id) setB(leerBorrador(id).trim().split('\n')[0]); };
    window.addEventListener('jc-borrador', f);
    return () => window.removeEventListener('jc-borrador', f);
  }, [id]);
  return b;
}

export const Composer = forwardRef<ComposerHandle, Props>(function Composer(
  { placeholder = 'Escribe a Jarvis…', running, disabled, kind, chipLabel, onChip, onSend, onStop, autoFocus, cargando, onUpload, allowDocs, chatId, onArchivosSinChat, borradorId, historial, comandos }, ref,
) {
  const [text, setText] = useState(() => (borradorId ? leerBorrador(borradorId) : ''));
  // navegación por el historial: posición (null = no se navega) y lo que había escrito antes de empezar
  const nav = useRef<{ i: number; borrador: string } | null>(null);
  // borrador: lo que escribes se queda guardado en este dispositivo aunque no lo envíes (se borra al enviar);
  // mientras se recorre el historial no se toca (si sales del chat, el borrador sigue siendo lo tuyo)
  useEffect(() => { if (borradorId && !nav.current) guardarBorrador(borradorId, text); }, [borradorId, text]);
  const [imgs, setImgs] = useState<PendienteImg[]>([]);
  const [docs, setDocs] = useState<PendingDoc[]>([]);
  const [subiendoImgs, setSubiendoImgs] = useState(false);
  const ta = useRef<HTMLTextAreaElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const camInput = useRef<HTMLInputElement>(null);
  const [voz, setVoz] = useState<Voz>(null);
  const [vozS, setVozS] = useState(0);
  const rec = useRef<{ r: MediaRecorder; stream: MediaStream; cancelado: boolean } | null>(null);
  const abriendoMicro = useRef(false);   // pidiendo el micro (doble toque = una sola grabación)
  const textRef = useRef(text);
  textRef.current = text;
  // desplegable de comandos: solo mientras se escribe el nombre («/comp»), sin espacios ni saltos de línea
  const [selCmd, setSelCmd] = useState(0);
  const [cmdCerrado, setCmdCerrado] = useState('');   // Esc: se cierra para ese texto
  const listaCmd = useRef<HTMLDivElement>(null);
  const qCmd = comandos?.length ? text.match(/^\/([^\s/]*)$/)?.[1] : undefined;
  const cmds = qCmd != null && cmdCerrado !== text ? filtrarComandos(comandos!, qCmd) : [];
  const menuCmd = cmds.length > 0;
  useEffect(() => { setSelCmd(0); }, [qCmd]);
  useEffect(() => { listaCmd.current?.querySelector('.cmd-item.is-sel')?.scrollIntoView({ block: 'nearest' }); }, [selCmd, menuCmd]);

  useLayoutEffect(() => {
    const el = ta.current; if (!el) return;
    el.style.height = 'auto';
    el.style.height = Math.min(el.scrollHeight, Math.round(window.innerHeight * 0.38)) + 'px';
  }, [text]);

  // ---- Adjuntar documento: elegir ficheros, subirlos y mostrarlos como chip hasta el envío ----
  // cola de subidas: como mucho SUBIDAS_A_LA_VEZ en paralelo (una carpeta de 500 archivos no satura la conexión)
  const cola = useRef<PendingDoc[]>([]);
  const enCurso = useRef(0);
  const quitados = useRef(new Set<string>());
  const siguienteSubida = () => {
    while (chatId && enCurso.current < SUBIDAS_A_LA_VEZ && cola.current.length) {
      const nd = cola.current.shift()!;
      if (quitados.current.has(nd.localId)) continue;
      enCurso.current++;
      api.uploadFile(chatId, nd.file, (p) => setDocs((d) => d.map((x) => (x.localId === nd.localId ? { ...x, progreso: p } : x))), nd.ruta).then(
        (subido) => setDocs((d) => d.map((x) => (x.localId === nd.localId ? { ...x, subiendo: false, subido } : x))),
        (e: Error) => setDocs((d) => d.map((x) => (x.localId === nd.localId ? { ...x, subiendo: false, error: e.message } : x))),
      ).finally(() => { enCurso.current--; siguienteSubida(); });
    }
  };
  const elegirDocs = (files: ArchivoSuelto[]) => {
    if (!chatId || !files.length) return;
    const nuevos: PendingDoc[] = files.map(({ file, ruta }) => ({ localId: `${Date.now()}-${Math.random()}`, file, ruta, subiendo: true }));
    setDocs((d) => [...d, ...nuevos]);
    cola.current.push(...nuevos);
    siguienteSubida();
  };
  const quitarDoc = (localId: string) => { quitados.current.add(localId); setDocs((d) => d.filter((x) => x.localId !== localId)); };
  const subiendoDocs = docs.some((d) => d.subiendo);

  /** reparte lo elegido/soltado/pegado: imágenes sueltas → imagen (si el agente ve imágenes); lo demás (y lo de carpetas) → archivo */
  const adjuntar = (lista: ArchivoSuelto[]) => {
    if (!lista.length) return;
    if (!chatId && onArchivosSinChat) { onArchivosSinChat(lista, textRef.current); return; }
    const imagenes: File[] = [];
    const archivos: ArchivoSuelto[] = [];
    for (const a of lista) {
      if (onUpload && !a.ruta && IMG_DIRECTA.test(a.file.type) && a.file.size <= IMG_MAX) imagenes.push(a.file);
      else archivos.push(a);
    }
    if (imagenes.length) setImgs((prev) => [...prev, ...imagenes.map((file) => ({ file, preview: URL.createObjectURL(file) }))]);
    if (archivos.length) {
      if (allowDocs && chatId) elegirDocs(archivos);
      else toast(imagenes.length ? 'Aquí solo se pueden adjuntar imágenes' : 'Aquí no se pueden adjuntar archivos');
    }
  };
  const elegirArchivos = (files: FileList | null) => {
    if (files) adjuntar(Array.from(files, (file) => ({ file })));
    if (fileInput.current) fileInput.current.value = '';
    if (camInput.current) camInput.current.value = '';
  };
  const adjuntarRef = useRef(adjuntar);
  adjuntarRef.current = adjuntar;
  useImperativeHandle(ref, () => ({
    focus: () => ta.current?.focus(),
    setText: (t) => { setText(t); setTimeout(() => ta.current?.focus(), 0); },
    adjuntar: (a) => adjuntarRef.current(a),
  }));
  // chat recién creado al soltar archivos en «Nuevo chat»: recoge esos archivos y el texto que ya había escrito
  useEffect(() => {
    if (!chatId) return;
    const e = recogerEntrega(chatId);
    if (!e) return;
    if (e.texto) setText(e.texto);
    adjuntarRef.current(e.archivos);
  }, [chatId]);
  const quitarImagen = (i: number) => setImgs((prev) => { URL.revokeObjectURL(prev[i].preview); return prev.filter((_, j) => j !== i); });

  const vacio = !text.trim() && imgs.length === 0 && docs.length === 0;
  /** `dictado`: texto de una nota de voz ya transcrita (se envía aunque el cuadro esté vacío) */
  const enviar = async (dictado?: string): Promise<boolean> => {
    if ((vacio && !dictado) || disabled || subiendoDocs || subiendoImgs) return false;
    const t = dictado ? [text.trim(), dictado].filter(Boolean).join('\n\n') : text.trim();
    const pendImgs = imgs;
    const documents = docs.map((d) => d.subido).filter((d): d is UploadedDoc => !!d);
    nav.current = null;
    if (t && borradorId) {
      const l = enviadosSesion.get(borradorId) ?? [];
      if (l[l.length - 1] !== t) enviadosSesion.set(borradorId, [...l, t].slice(-100));
    }
    setText('');
    setImgs([]);
    setDocs([]);
    let attachments: Attachment[] | undefined;
    if (pendImgs.length && onUpload) {
      setSubiendoImgs(true);
      try {
        attachments = await Promise.all(pendImgs.map((p) => onUpload(p.file)));
      } catch (e) {
        toast(`No se pudieron subir las imágenes: ${(e as Error).message}`);
        setSubiendoImgs(false);
        setImgs(pendImgs);
        setText(t);
        return false;
      } finally {
        pendImgs.forEach((p) => URL.revokeObjectURL(p.preview));
        setSubiendoImgs(false);
      }
    }
    void onSend(t, attachments, documents.length ? documents : undefined);
    if (!esMovilTactil()) ta.current?.focus();
    return true;
  };
  // la nota de voz termina de transcribirse más tarde: siempre con el `enviar` del último render (adjuntos y estado al día)
  const enviarRef = useRef(enviar);
  enviarRef.current = enviar;
  // ---- Notas de voz ----
  useEffect(() => {
    if (voz?.fase !== 'grabando') return;
    const tick = () => {
      const s = (Date.now() - voz.inicio) / 1000;
      setVozS(s);
      if (s >= VOZ_MAX_S) pararVoz(false);
    };
    tick();
    const iv = setInterval(tick, 250);
    return () => clearInterval(iv);
  }, [voz]);   // eslint-disable-line react-hooks/exhaustive-deps
  // al salir del chat con el micro abierto: se suelta (y no se envía nada)
  useEffect(() => () => { const x = rec.current; if (x) { x.cancelado = true; try { x.r.stop(); } catch { /* */ } x.stream.getTracks().forEach((t) => t.stop()); } }, []);

  const transcribirYEnviar = async (audio: Blob, segundos: number) => {
    if (segundos < 0.7 || audio.size < 600) { setVoz(null); toast('Nota demasiado corta: mantén la grabación un poco más'); return; }
    setVoz({ fase: 'transcribiendo' });
    try {
      const r = await api.transcribir(audio, chatId);
      const dicho = r.text.trim();
      if (!dicho) { toast('No se ha entendido nada en el audio'); return; }
      if (!(await enviarRef.current(dicho))) {
        // no se pudo mandar ya (p. ej. aún se sube un archivo): el texto queda en el cuadro para enviarlo a mano
        setText((prev) => [prev.trim(), dicho].filter(Boolean).join('\n\n'));
        toast('Nota transcrita: queda en el cuadro, envíala cuando acabe la subida');
      }
    } catch (e) {
      toast(`No se pudo transcribir la nota: ${(e as Error).message}`, { label: 'Reintentar', run: () => void transcribirYEnviar(audio, segundos) });
    } finally {
      setVoz(null);
    }
  };
  const empezarVoz = async () => {
    if (!vozSoportada()) { toast('Este navegador no permite grabar audio'); return; }
    if (rec.current || abriendoMicro.current) return;
    abriendoMicro.current = true;
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    } catch (e) { toast(errorMicro(e)); return; } finally { abriendoMicro.current = false; }
    api.prepararVoz().catch(() => { /* si falla, se carga al transcribir */ });
    const mime = mimeVoz();
    let r: MediaRecorder;
    try { r = new MediaRecorder(stream, mime ? { mimeType: mime, audioBitsPerSecond: 32000 } : undefined); } catch (e) {
      stream.getTracks().forEach((t) => t.stop());
      toast(`No se pudo grabar: ${(e as Error).message}`); return;
    }
    const trozos: Blob[] = [];
    const inicio = Date.now();
    const x = { r, stream, cancelado: false };
    rec.current = x;
    r.ondataavailable = (ev) => { if (ev.data.size) trozos.push(ev.data); };
    r.onstop = () => {
      stream.getTracks().forEach((t) => t.stop());
      rec.current = null;
      if (x.cancelado) { setVoz(null); return; }
      void transcribirYEnviar(new Blob(trozos, { type: (r.mimeType || mime || 'audio/webm').split(';')[0] }), (Date.now() - inicio) / 1000);
    };
    r.onerror = () => { x.cancelado = true; try { r.stop(); } catch { /* */ } stream.getTracks().forEach((t) => t.stop()); rec.current = null; setVoz(null); toast('La grabación se cortó'); };
    r.start(1000);
    setVozS(0);
    setVoz({ fase: 'grabando', inicio });
  };
  /** cancelar=true: se descarta; si no, se para y se transcribe+envía */
  const pararVoz = (cancelar: boolean) => {
    const x = rec.current; if (!x) { setVoz(null); return; }
    x.cancelado = cancelar;
    try { x.r.stop(); } catch { x.stream.getTracks().forEach((t) => t.stop()); rec.current = null; setVoz(null); }
  };

  /** historial completo: el de la vista + lo enviado en esta sesión que aún no esté en ella */
  const listaHistorial = (): string[] => {
    const base = historial ?? [];
    const extra = (borradorId ? enviadosSesion.get(borradorId) ?? [] : []).filter((t) => !base.includes(t));
    return [...base, ...extra];
  };
  /** pone un texto del historial (o el borrador) en el cuadro con el cursor al principio o al final */
  const ponerTexto = (t: string, cursor: 'inicio' | 'fin') => {
    setText(t);
    requestAnimationFrame(() => {
      const el = ta.current; if (!el) return;
      const pos = cursor === 'inicio' ? 0 : t.length;
      el.setSelectionRange(pos, pos);
      if (cursor === 'inicio') el.scrollTop = 0; else el.scrollTop = el.scrollHeight;
    });
  };
  /** ↑ / ↓ / Esc sobre el historial; true si la tecla se ha usado */
  const teclaHistorial = (e: KeyboardEvent<HTMLTextAreaElement>): boolean => {
    if (esTelefono() || e.nativeEvent.isComposing || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || e.defaultPrevented) return false;
    const el = e.currentTarget;
    const v = el.value;
    const ini = el.selectionStart, fin = el.selectionEnd;
    if (e.key === 'Escape') {
      if (!nav.current) return false;
      const b = nav.current.borrador;
      nav.current = null;
      ponerTexto(b, 'fin');
      return true;
    }
    if (ini !== fin) return false;   // con texto seleccionado, las flechas hacen lo de siempre
    if (e.key === 'ArrowUp') {
      // empezar: cuadro vacío o cursor al principio; seguir: cursor en la primera línea
      if (nav.current ? ini > 0 && v.lastIndexOf('\n', ini - 1) !== -1 : (v !== '' && ini !== 0)) return false;
      const lista = listaHistorial();
      const i = (nav.current ? nav.current.i : lista.length) - 1;
      if (i < 0) return !!nav.current;   // ya en el más antiguo: no se mueve
      if (!nav.current) nav.current = { i, borrador: v }; else nav.current.i = i;
      ponerTexto(lista[i], 'inicio');
      return true;
    }
    if (e.key === 'ArrowDown') {
      if (!nav.current || v.indexOf('\n', ini) !== -1) return false;   // solo navegando y en la última línea
      const lista = listaHistorial();
      const i = nav.current.i + 1;
      if (i >= lista.length) {
        const b = nav.current.borrador;
        nav.current = null;
        ponerTexto(b, 'fin');
      } else {
        nav.current.i = i;
        ponerTexto(lista[i], 'fin');
      }
      return true;
    }
    return false;
  };

  /** elegir un comando: si no espera nada se envía ya; si lleva argumentos queda «/nombre » para seguir escribiendo */
  const elegirComando = (c: Comando, enviarYa: boolean) => {
    if (enviarYa && c.directo && !imgs.length && !docs.length) {
      const t = `/${c.name}`;
      if (borradorId) { const l = enviadosSesion.get(borradorId) ?? []; if (l[l.length - 1] !== t) enviadosSesion.set(borradorId, [...l, t].slice(-100)); }
      nav.current = null;
      setText('');
      void onSend(t);
      if (!esMovilTactil()) ta.current?.focus();
      return;
    }
    ponerTexto(`/${c.name} `, 'fin');
    ta.current?.focus();
  };
  /** teclas con el desplegable abierto; true si la tecla se ha usado */
  const teclaComandos = (e: KeyboardEvent<HTMLTextAreaElement>): boolean => {
    if (!menuCmd || e.nativeEvent.isComposing || e.altKey || e.ctrlKey || e.metaKey) return false;
    if (e.key === 'ArrowDown') { setSelCmd((i) => (i + 1) % cmds.length); return true; }
    if (e.key === 'ArrowUp') { setSelCmd((i) => (i - 1 + cmds.length) % cmds.length); return true; }
    if (e.key === 'Escape') { setCmdCerrado(text); return true; }
    if (e.key === 'Tab' && !e.shiftKey) { elegirComando(cmds[Math.min(selCmd, cmds.length - 1)], false); return true; }
    if (e.key === 'Enter' && !e.shiftKey && !esTelefono()) { elegirComando(cmds[Math.min(selCmd, cmds.length - 1)], true); return true; }
    return false;
  };

  const mostrarStop = running && vacio;
  // micro: como WhatsApp, cuando el cuadro está vacío (al escribir desaparece y deja sitio al texto)
  const mostrarMicro = vozSoportada() && !text.trim();
  // chat nuevo: el clip también (en móvil y escritorio): al adjuntar se crea el chat y se sube ahí
  const clipSinChat = !chatId && !!onArchivosSinChat;
  const mostrarClip = !!onUpload || (allowDocs && !!chatId) || clipSinChat;
  const accept = (allowDocs && chatId) || clipSinChat ? DOC_ACCEPT : onUpload ? 'image/*' : '';
  // Cámara: solo con subida de imágenes y en móvil/APK (en escritorio no hay cámara útil).
  // En la APK, `capture` hace que Capacitor abra la cámara del sistema (ACTION_IMAGE_CAPTURE) sin permiso CAMERA.
  const mostrarCamara = mostrarClip && (esMovilTactil() || !!(window as unknown as { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor?.isNativePlatform?.());

  return (
    <div className={`composer ${disabled ? 'is-disabled' : ''} ${chipLabel ? '' : 'is-inline'}`}>
      {menuCmd && !voz && (
        <div className="cmd-menu" ref={listaCmd} role="listbox" aria-label="Comandos">
          {cmds.map((c, i) => (
            <button
              key={c.name} type="button" role="option" aria-selected={i === selCmd}
              className={`cmd-item ${i === selCmd ? 'is-sel' : ''}`}
              onMouseDown={(e) => e.preventDefault()}   // que el cuadro no pierda el foco (ni se cierre el teclado del móvil)
              onMouseEnter={() => { if (!esMovilTactil()) setSelCmd(i); }}
              onClick={() => elegirComando(c, true)}
            >
              <span className="cmd-cab">
                <b className="cmd-nombre">/{c.name}</b>
                {c.args && <span className="cmd-args">{c.args}</span>}
                {TIPO_COMANDO[c.tipo] && <span className={`cmd-tipo cmd-tipo--${c.tipo}`}>{TIPO_COMANDO[c.tipo]}</span>}
              </span>
              {c.description && <span className="cmd-desc">{c.description}{c.aliases?.length ? <em> · también /{c.aliases.join(', /')}</em> : null}</span>}
            </button>
          ))}
        </div>
      )}
      {imgs.length > 0 && (
        <div className="composer-imgs">
          {imgs.map((im, i) => (
            <div key={i} className="composer-img">
              <img src={im.preview} alt={im.file.name} />
              <button type="button" className="composer-img-x" onClick={() => quitarImagen(i)} aria-label="Quitar imagen"><IcX size={13} /></button>
            </div>
          ))}
        </div>
      )}
      {docs.length > 0 && (
        <div className="composer-docs">
          {docs.map((d) => (
            <span key={d.localId} className={`doc-chip doc-chip--pending ${d.error ? 'is-error' : ''}`}>
              {d.subiendo ? <Mark size={14} spin /> : <IcFile size={14} />}
              <span className="doc-chip-name" title={d.ruta || d.file.name}>{d.ruta || d.file.name}</span>
              <span className="doc-chip-size" title={d.error}>{d.error ? 'Error' : d.subiendo ? `${Math.round((d.progreso ?? 0) * 100)} %` : peso(d.subido?.size ?? d.file.size)}</span>
              <button type="button" className="doc-chip-x" onClick={() => quitarDoc(d.localId)} aria-label="Quitar"><IcX size={12} /></button>
            </span>
          ))}
        </div>
      )}
      {voz ? (
        <div className={`composer-voz ${voz.fase === 'grabando' ? 'is-rec' : ''}`} role="status">
          <button type="button" className="icon-btn composer-clip" onClick={() => pararVoz(true)} disabled={voz.fase !== 'grabando'} aria-label="Cancelar nota de voz">
            <IcX size={19} />
          </button>
          <div className="composer-voz-info">
            {voz.fase === 'grabando' ? (<><i className="composer-voz-punto" aria-hidden /><b>{mmss(vozS)}</b><em>Grabando…</em></>)
              : (<><Mark size={16} spin /><em>Transcribiendo…</em></>)}
          </div>
          {voz.fase === 'grabando' ? (
            <button type="button" className="send" onClick={() => pararVoz(false)} aria-label="Parar y enviar nota de voz">
              <IcSend size={19} />
            </button>
          ) : (
            <button type="button" className="send is-loading" disabled aria-label="Transcribiendo…"><Mark size={18} spin /></button>
          )}
        </div>
      ) : (<>
      <textarea
        ref={ta}
        rows={1}
        value={text}
        placeholder={placeholder}
        autoFocus={autoFocus && !esMovilTactil()}
        enterKeyHint={esTelefono() ? 'enter' : 'send'}
        onChange={(e) => {
          // al tocar un mensaje recuperado deja de ser historial: es texto nuevo a enviar (el mensaje antiguo no cambia)
          nav.current = null;
          setText(e.target.value);
        }}
        onPaste={(e) => {
          // captura / imagen / archivos copiados: se adjuntan; si el portapapeles trae texto, pegado normal
          if (!(chatId || onArchivosSinChat || onUpload)) return;
          const a = archivosDelPegado(e.clipboardData);
          if (!a) return;
          e.preventDefault();
          adjuntar(a);
        }}
        onKeyDown={(e) => {
          if (teclaComandos(e)) { e.preventDefault(); e.stopPropagation(); return; }
          if (teclaHistorial(e)) { e.preventDefault(); e.stopPropagation(); return; }
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && !esTelefono()) { e.preventDefault(); void enviar(); }
        }}
        aria-label="Mensaje"
      />
      <div className="composer-bar">
        <div className="composer-left">
          {mostrarClip && (
            <button type="button" className="icon-btn composer-clip" disabled={disabled} onClick={() => fileInput.current?.click()} aria-label="Adjuntar">
              <IcPaperclip size={19} />
            </button>
          )}
          {mostrarCamara && (
            <button type="button" className="icon-btn composer-clip" disabled={disabled} onClick={() => camInput.current?.click()} aria-label="Hacer foto">
              <IcCamera size={19} />
            </button>
          )}
          {mostrarMicro && (
            <button type="button" className="icon-btn composer-clip" disabled={disabled || cargando || subiendoImgs} onClick={() => void empezarVoz()} aria-label="Grabar nota de voz">
              <IcMic size={19} />
            </button>
          )}
          {chipLabel && (
            <button type="button" className="chip" onClick={onChip}>
              <AgentIcon kind={kind} size={20} />
              {typeof chipLabel === 'string' ? <span className="chip-l">{chipLabel}</span> : <EtiquetaSelector p={chipLabel} className="chip-l" />}
              <IcChevronDown size={14} />
            </button>
          )}
        </div>
        {cargando || subiendoImgs ? (
          <button type="button" className="send is-loading" disabled aria-label="Enviando…">
            <Mark size={18} spin />
          </button>
        ) : mostrarStop ? (
          <button type="button" className="send is-stop" onClick={onStop} aria-label="Parar">
            <IcStop size={22} />
          </button>
        ) : (
          <button type="button" className="send" disabled={vacio || disabled || subiendoDocs} onClick={() => void enviar()} aria-label="Enviar">
            <IcSend size={19} />
          </button>
        )}
      </div>
      </>)}
      {mostrarClip && (
        <input ref={fileInput} type="file" accept={accept} multiple hidden onChange={(e) => elegirArchivos(e.target.files)} />
      )}
      {mostrarCamara && (
        <input ref={camInput} type="file" accept="image/*" capture="environment" hidden onChange={(e) => elegirArchivos(e.target.files)} />
      )}
    </div>
  );
});
