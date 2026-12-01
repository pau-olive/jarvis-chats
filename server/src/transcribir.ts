// Notas de voz: el audio que graba Pau en el compositor se transcribe aquí con faster-whisper (CPU, int8).
// Bajo demanda: al pulsar el micro la web llama a /api/transcribir/preparar y se arranca transcribir.py --servidor,
// que carga el modelo MIENTRAS Pau habla (cargarlo cuesta 25 s-4 min si el disco del servidor va cargado; transcribir,
// pocos segundos). Tras JC_WHISPER_IDLE_MIN minutos sin notas, el proceso se cierra: nada queda residente en RAM.
// De una en una (cola): un solo modelo cargado.
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = path.join(here, 'transcribir.py');
const PYTHON = process.env.JC_WHISPER_PYTHON || 'python3';
/** modelo de faster-whisper (en caché en el servidor: tiny, base, medium) */
export const MODELO_VOZ = process.env.JC_WHISPER_MODEL || 'base';
const IDLE_MS = Number(process.env.JC_WHISPER_IDLE_MIN || 10) * 60_000;
const CARGA_MS = Number(process.env.JC_WHISPER_LOAD_TIMEOUT_MS || 8 * 60_000);
const TRANSCRIBIR_MS = Number(process.env.JC_WHISPER_TIMEOUT_MS || 5 * 60_000);

export interface Transcripcion { text: string; duration: number; lang: string; model: string; secs: number }
type Resp = Partial<Transcripcion> & { error?: string; ready?: boolean; load?: number };

interface Worker { p: ChildProcessWithoutNullStreams; listo: Promise<void>; esperando: ((r: Resp) => void) | null; muerto: boolean }
let w: Worker | null = null;
let idle: ReturnType<typeof setTimeout> | undefined;
let cola: Promise<unknown> = Promise.resolve();

function cerrar(x: Worker, porque: string) {
  if (x.muerto) return;
  x.muerto = true;
  if (w === x) w = null;
  console.log(`[voz] transcriptor cerrado (${porque})`);
  try { x.p.stdin.end(); } catch { /* */ }
  setTimeout(() => { try { x.p.kill('SIGKILL'); } catch { /* */ } }, 5000).unref();
}

function programarCierre() {
  clearTimeout(idle);
  idle = setTimeout(() => { if (w) cerrar(w, 'sin uso'); }, IDLE_MS);
  idle.unref();
}

function arrancar(): Worker {
  if (w && !w.muerto) { programarCierre(); return w; }
  const t0 = Date.now();
  const p = spawn(PYTHON, [SCRIPT, '--servidor', MODELO_VOZ], {
    stdio: ['pipe', 'pipe', 'pipe'],
    env: { ...process.env, OMP_NUM_THREADS: process.env.JC_WHISPER_THREADS || '8', HF_HUB_OFFLINE: '1', PYTHONUNBUFFERED: '1' },
  });
  let err = '';
  let resto = '';
  let alListo: (() => void) | null = null, alFallar: ((e: Error) => void) | null = null;
  const x: Worker = {
    p, esperando: null, muerto: false,
    listo: new Promise<void>((res, rej) => { alListo = res; alFallar = rej; }),
  };
  x.listo.catch(() => { /* lo recoge quien espere */ });
  const tCarga = setTimeout(() => { alFallar?.(new Error('El modelo de voz tarda demasiado en cargar (servidor muy cargado)')); cerrar(x, 'carga lenta'); }, CARGA_MS);
  p.stderr.on('data', (c: Buffer) => { err = (err + c.toString('utf8')).slice(-4000); });
  p.stdout.on('data', (c: Buffer) => {
    resto += c.toString('utf8');
    let i: number;
    while ((i = resto.indexOf('\n')) >= 0) {
      const linea = resto.slice(0, i).trim(); resto = resto.slice(i + 1);
      if (!linea) continue;
      let j: Resp; try { j = JSON.parse(linea); } catch { continue; }
      if ('ready' in j) {
        clearTimeout(tCarga);
        if (j.ready) { console.log(`[voz] modelo ${MODELO_VOZ} cargado en ${((Date.now() - t0) / 1000).toFixed(1)} s`); alListo?.(); }
        else { alFallar?.(new Error(`No se pudo cargar el modelo de voz: ${j.error || '?'}`)); cerrar(x, 'error de carga'); }
        continue;
      }
      const cb = x.esperando; x.esperando = null; cb?.(j);
    }
  });
  p.on('error', (e) => { clearTimeout(tCarga); alFallar?.(new Error(`No se pudo lanzar el transcriptor: ${e.message}`)); cerrar(x, 'no arranca'); });
  p.on('close', (code) => {
    clearTimeout(tCarga);
    if (!x.muerto) console.error('[voz] el transcriptor terminó solo', code, err.slice(-1500));
    alFallar?.(new Error('El transcriptor se cerró al cargar'));
    const cb = x.esperando; x.esperando = null; cb?.({ error: 'El transcriptor se cerró a mitad' });
    x.muerto = true; if (w === x) w = null;
  });
  w = x;
  programarCierre();
  return x;
}

/** arranca (si no lo está) el transcriptor y empieza a cargar el modelo: se llama al pulsar el micro */
export function prepararVoz(): { model: string } {
  arrancar();
  return { model: MODELO_VOZ };
}

async function una(audio: string, idioma: string): Promise<Transcripcion> {
  const x = arrancar();
  await x.listo;
  if (x.muerto) throw new Error('El transcriptor se cerró');
  const j = await new Promise<Resp>((resolve) => {
    const t = setTimeout(() => { x.esperando = null; resolve({ error: 'La transcripción tardó demasiado' }); cerrar(x, 'transcripción lenta'); }, TRANSCRIBIR_MS);
    x.esperando = (r) => { clearTimeout(t); resolve(r); };
    x.p.stdin.write(JSON.stringify({ audio, lang: idioma }) + '\n');
  });
  programarCierre();
  if (j.error) {
    console.error('[voz]', j.error);
    if (/InvalidData|Errno 1094995529|EOF|could not find codec/i.test(j.error)) throw new Error('El audio llegó dañado o en un formato que no se entiende');
    throw new Error(j.error.startsWith('La ') || j.error.startsWith('El ') ? j.error : `No se pudo transcribir: ${j.error.slice(0, 200)}`);
  }
  return { text: String(j.text || ''), duration: Number(j.duration) || 0, lang: String(j.lang || idioma), model: String(j.model || MODELO_VOZ), secs: Number(j.secs) || 0 };
}

/** transcribe un fichero de audio (webm/ogg/opus/mp3/wav/m4a: lo decodifica faster-whisper con PyAV) */
export function transcribir(audio: string, idioma = 'es'): Promise<Transcripcion> {
  const r = cola.then(() => una(audio, idioma));
  cola = r.catch(() => undefined);
  return r;
}
