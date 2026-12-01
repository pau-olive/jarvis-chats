// Motivo de parada de un chat (alerta de la lista): por qué se paró un chat, un subagente o un shell sin terminar bien.
// Se deduce del texto del error que ya enseña el chat (de cualquier adaptador) o del aviso de fin de un subagente,
// y se resume en una frase corta: «Límite de 5 h de la cuenta info · vuelve 14:10», «Error de la API», «Se cortó al reiniciar».
import type { ChatStop } from '../../shared/types.ts';
import { clip, oneLine } from './util.ts';

const MESES = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const DIAS = ['dom', 'lun', 'mar', 'mié', 'jue', 'vie', 'sáb'];
const TZ = 'Europe/Madrid';

/** Partes de una fecha en hora de Madrid (la de Pau), sin depender de la zona del proceso. */
function enMadrid(ms: number) {
  const f = new Intl.DateTimeFormat('en-GB', { timeZone: TZ, year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', hourCycle: 'h23' });
  const p = Object.fromEntries(f.formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return { y: +p.year, mo: +p.month - 1, d: +p.day, h: +p.hour, mi: +p.minute };
}
/** ms de una hora de pared de Madrid (año, mes 0-11, día, hora, minuto) */
function deMadrid(y: number, mo: number, d: number, h: number, mi: number): number {
  let t = Date.UTC(y, mo, d, h, mi);
  for (let k = 0; k < 2; k++) {               // corrige el desfase de la zona (dos pasadas bastan, también en el cambio de hora)
    const w = enMadrid(t);
    t += Date.UTC(y, mo, d, h, mi) - Date.UTC(w.y, w.mo, w.d, w.h, w.mi);
  }
  return t;
}

/**
 * Hora de reanudación de un límite («resets 2:10pm (Europe/Madrid)», «resets Nov 14, 2pm», «se reinicia a las 14:10»).
 * Devuelve ms o undefined. La hora sin fecha es la próxima vez que llega (hoy o mañana).
 */
export function horaReinicio(raw: string, now = Date.now()): number | undefined {
  let m = raw.match(/resets?\s+(?:at\s+)?(?:([a-z]{3})[a-z]*\.?\s+(\d{1,2}),?\s+(?:at\s+)?)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)?/i);
  let mes: number | undefined, dia: number | undefined, h: number, mi: number;
  if (m) {
    if (m[1]) { const i = MESES.indexOf(m[1].toLowerCase()); if (i >= 0) { mes = i; dia = +m[2]; } }
    h = +m[3]; mi = m[4] ? +m[4] : 0;
    const ap = m[5]?.toLowerCase();
    if (ap === 'pm' && h < 12) h += 12;
    if (ap === 'am' && h === 12) h = 0;
  } else {
    m = raw.match(/se reinicia (?:el \S+ \d{1,2} )?a las (\d{1,2}):(\d{2})/i);
    if (!m) return undefined;
    h = +m[1]; mi = +m[2];
  }
  if (h > 23 || mi > 59) return undefined;
  const hoy = enMadrid(now);
  if (mes != null && dia != null) {
    let t = deMadrid(hoy.y, mes, dia, h, mi);
    if (t < now - 180 * 86_400_000) t = deMadrid(hoy.y + 1, mes, dia, h, mi);   // «Jan 2» visto en diciembre
    return t;
  }
  let t = deMadrid(hoy.y, hoy.mo, hoy.d, h, mi);
  if (t < now - 60_000) t = deMadrid(hoy.y, hoy.mo, hoy.d + 1, h, mi);
  return t;
}

/** «14:10», «mañana 14:10», «el vie 14:10» (hora de Madrid) */
export function cuandoVuelve(t: number, now = Date.now()): string {
  const a = enMadrid(t), b = enMadrid(now);
  const hhmm = `${a.h}:${String(a.mi).padStart(2, '0')}`;
  const dias = Math.round((Date.UTC(a.y, a.mo, a.d) - Date.UTC(b.y, b.mo, b.d)) / 86_400_000);
  if (dias <= 0) return hhmm;
  if (dias === 1) return `mañana ${hhmm}`;
  return `el ${DIAS[new Date(Date.UTC(a.y, a.mo, a.d)).getUTCDay()]} ${a.d} ${hhmm}`;
}

const primeraMayus = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const primeraMinus = (s: string) => (/^[A-ZÁÉÍÓÚ][a-záéíóúñ]/.test(s) && !/^(API|IA|PC|ASUS|Codex|Claude|Jarvis)\b/.test(s) ? s.charAt(0).toLowerCase() + s.slice(1) : s);

export type Quien = 'subagente' | 'shell';

/**
 * Resume un texto de error en un motivo de parada corto. null = no es una parada que avisar (p. ej. «Interrumpido.», que lo hizo Pau).
 * `account`: cuenta de Claude del chat (si el texto no la dice). `quien`: la parada es de un subagente/shell, no del chat.
 */
export function motivoParada(texto: string, o: { account?: string; quien?: Quien } = {}): Omit<ChatStop, 'at'> | null {
  const raw = oneLine(String(texto || '')).trim();
  if (!raw) return null;
  const t = raw.toLowerCase();
  if (/^interrumpido\.?$|was interrupted|request was aborted|\[request interrupted/.test(t)) return null;
  let kind: ChatStop['kind'] = 'error';
  let corto: string;
  let until: number | undefined;
  const cuenta = raw.match(/la cuenta \*{0,2}([\w.@-]+)\*{0,2}/i)?.[1] ?? o.account;
  if (/hit your .{0,20}limit|usage.?limit|rate.?limit|\b429\b|llegado a su límite|límite de uso|too many requests/.test(t)) {
    kind = 'limit';
    until = horaReinicio(raw);
    // «session limit» es como la cuenta por defecto llama a la ventana de 5 h (13/11/2026)
    const tipo = /5-hour|five.?hour|5 horas|5 h\b|session limit|límite de sesión/.test(t) ? 'de 5 h' : /week|semanal/.test(t) ? 'semanal' : /daily|diari/.test(t) ? 'diario' : 'de uso';
    const de = /codex/.test(t) ? ' de Codex' : cuenta ? ` de la cuenta ${cuenta}` : '';
    corto = `Límite ${tipo}${de}`;
  } else if (/attention required/.test(t) || (/cloudflare/.test(t) && /\b403\b/.test(t))) {
    // 13/11/2026 desde las 10:47: «API Error: 403 Attention Required! | Cloudflare». No es la cuenta ni la sesión:
    // es un bloqueo temporal de Cloudflare a la IP (adapters/claude.ts ya reintenta solo a los 15/30/60/120 s).
    kind = 'api'; corto = 'Bloqueo temporal de Cloudflare (reintenta en un minuto)';
  } else if (/overloaded|\b529\b|saturad/.test(t)) {
    kind = 'api'; corto = 'API de Claude saturada';
  } else if (/unauthori[sz]ed|\b401\b|no está autenticad|oauth token (has )?expired|run \/login|not logged in|invalid api key|caducó/.test(t)) {
    kind = 'api'; corto = 'Sesión caducada: hay que volver a entrar';
  } else if (/apagad|fuera de la red/.test(t)) {
    kind = 'offline'; corto = 'IA local apagada o fuera de la red';
  } else if (/gateway.*caído|jarvis no responde/.test(t)) {
    kind = 'offline'; corto = 'Jarvis no responde (gateway caído)';
  } else if (/no se ha podido conectar|sin conexión|econnrefused|econnreset|enotfound|etimedout|fetch failed|connection error|network|socket hang up/.test(t)) {
    kind = 'offline'; corto = 'Sin conexión';
  } else if (/proceso del chat se perdió/.test(t)) {
    kind = 'crash'; corto = 'Proceso caído';
  } else if (/proceso del agente se cerró/.test(t)) {
    kind = 'crash';
    const cod = raw.match(/código (-?\d+)/)?.[1];
    corto = `El agente se cerró${/turno en curso no terminó/.test(t) ? ' a mitad' : ''}${cod ? ` (código ${cod})` : ''}`;
  } else if (/context.?window|prompt is too long|ventana de contexto|demasiado larg/.test(t)) {
    corto = 'Conversación demasiado larga';
  } else if (/límite de tokens|max.?tokens/.test(t)) {
    corto = 'Respuesta cortada (límite de tokens)';
  } else if (/se ha negado|refus/.test(t)) {
    corto = 'El modelo se negó a responder';
  } else if (/máximo de pasos|max.?turn/.test(t)) {
    corto = 'Máximo de pasos del turno';
  } else if (/no se pudo enviar/.test(t)) {
    corto = 'No se pudo enviar';
  } else if (/exit code (\d+)|código (\d+)/.test(t)) {
    kind = 'crash'; corto = `Terminó con error (código ${raw.match(/(?:exit code|código) (-?\d+)/i)![1]})`;
  } else if (/api error|api_error|internal server|\b5\d\d\b|claude terminó con error|error de codex|terminated early/.test(t)) {
    kind = 'api'; corto = 'Error de la API';
  } else {
    corto = clip(raw.replace(/\*\*/g, '').replace(/^(error:?\s*)/i, ''), 70);
  }
  const quien = o.quien === 'subagente' ? 'Subagente parado: ' : o.quien === 'shell' ? 'Shell parado: ' : '';
  let text = quien ? quien + primeraMinus(corto) : primeraMayus(corto);
  if (until) text += ` · vuelve ${cuandoVuelve(until)}`;
  return { kind, text, ...(until ? { until } : {}), ...(o.quien ? { sub: true } : {}), detail: clip(raw.replace(/\*\*/g, ''), 400) };
}
