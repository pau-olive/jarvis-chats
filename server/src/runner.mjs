#!/usr/bin/env node
// Runner de Jarvis Chats. Vive dentro de la sesión tmux `jc-<chatId>`.
//  - Lanza el CLI del agente según <chatDir>/launch.json {cmd,args,env,cwd}.
//  - Vuelca cada línea de stdout (y stderr, recortado) a <chatDir>/out.jsonl como
//    {"t":ms,"s":"o"|"e","l":"<línea en bruto>"}; al terminar escribe {"t":..,"s":"x","code":..}.
//  - Reenvía al stdin del CLI cada línea recibida por el socket unix <chatDir>/in.sock.
//    Las líneas {"__jc":"close"} piden un cierre ordenado (cierra stdin, espera, mata).
//  - Rota out.jsonl a out.prev.jsonl al pasar de MAX_OUT bytes (el backend sigue por inodo).
// No depende del backend: si el backend se reinicia, esto sigue vivo.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';

const chatDir = process.argv[2];
if (!chatDir) { console.error('uso: runner.mjs <chatDir>'); process.exit(2); }
const MAX_OUT = Number(process.env.JC_MAX_OUT || 16 * 1024 * 1024);
const MAX_ERR_LINE = 4000;

const spec = JSON.parse(fs.readFileSync(path.join(chatDir, 'launch.json'), 'utf8'));
const outPath = path.join(chatDir, 'out.jsonl');
const prevPath = path.join(chatDir, 'out.prev.jsonl');
const sockPath = path.join(chatDir, 'in.sock');

let outFd = fs.openSync(outPath, 'a');
let outSize = fs.fstatSync(outFd).size;

function rec(obj) {
  try { recInner(obj); } catch (e) { try { console.error('[runner] no se pudo escribir en out.jsonl:', e.message); } catch {} }
}
function recInner(obj) {
  const buf = Buffer.from(JSON.stringify(obj) + '\n');
  if (outSize + buf.length > MAX_OUT && outSize > 0) {
    try {
      fs.closeSync(outFd);
      fs.renameSync(outPath, prevPath);
    } catch {}
    outFd = fs.openSync(outPath, 'a');
    outSize = 0;
  }
  fs.writeSync(outFd, buf);
  outSize += buf.length;
}

// Entorno del CLI: el del runner sin secretos del backend + el del adaptador.
const env = { ...process.env };
for (const k of Object.keys(env)) if (k.startsWith('JC_') || k === 'TMUX' || k === 'TMUX_PANE') delete env[k];
Object.assign(env, spec.env || {});

const child = spawn(spec.cmd, spec.args || [], { cwd: spec.cwd || process.env.HOME, env, stdio: ['pipe', 'pipe', 'pipe'] });
fs.writeFileSync(path.join(chatDir, 'runner.pid'), `${process.pid} ${child.pid}\n`);
rec({ t: Date.now(), s: 's', pid: child.pid });

function lineSplitter(stream, s) {
  let buf = '';
  stream.setEncoding('utf8');
  stream.on('data', (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const l = buf.slice(0, i);
      buf = buf.slice(i + 1);
      if (l.length) rec({ t: Date.now(), s, l: s === 'e' ? l.slice(0, MAX_ERR_LINE) : l });
    }
  });
  stream.on('end', () => { if (buf.length) rec({ t: Date.now(), s, l: buf }); buf = ''; });
}
lineSplitter(child.stdout, 'o');
lineSplitter(child.stderr, 'e');

let stdinOpen = true;
child.stdin.on('error', () => { stdinOpen = false; });

function writeIn(line) {
  if (!stdinOpen) return;
  child.stdin.write(line.endsWith('\n') ? line : line + '\n');
}

let closing = false;
function closeGracefully() {
  if (closing) return;
  closing = true;
  try { child.stdin.end(); } catch {}
  stdinOpen = false;
  setTimeout(() => { try { child.kill('SIGTERM'); } catch {} }, 5000).unref();
  setTimeout(() => { try { child.kill('SIGKILL'); } catch {} }, 12000).unref();
}

try { fs.unlinkSync(sockPath); } catch {}
const server = net.createServer((sock) => {
  let buf = '';
  sock.setEncoding('utf8');
  sock.on('data', (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const l = buf.slice(0, i);
      buf = buf.slice(i + 1);
      if (!l.trim()) continue;
      if (l.startsWith('{"__jc"')) {
        try { const c = JSON.parse(l); if (c.__jc === 'close') closeGracefully(); if (c.__jc === 'ping') sock.write('pong\n'); } catch {}
        continue;
      }
      writeIn(l);
    }
  });
  sock.on('error', () => {});
});
server.listen(sockPath, () => { try { fs.chmodSync(sockPath, 0o600); } catch {} });

let terminado = false;
function terminar(code, signal) {
  if (terminado) return; terminado = true;
  rec({ t: Date.now(), s: 'x', code, signal });
  try { fs.closeSync(outFd); } catch {}
  try { server.close(); fs.unlinkSync(sockPath); } catch {}
  try { fs.unlinkSync(path.join(chatDir, 'runner.pid')); } catch {}
  process.exit(0);
}
// «close» llega cuando el proceso acabó Y sus streams se vaciaron (no se pierde el final de la salida, ni el `result`); si hay nietos
// que mantienen las tuberías abiertas, a los 5 s de «exit» se marca el final igualmente.
let salida = null;
child.on('exit', (code, signal) => { salida = { code, signal }; setTimeout(() => terminar(code, signal), 5000).unref(); });
child.on('close', (code, signal) => terminar(code ?? salida?.code ?? null, signal ?? salida?.signal ?? null));
child.on('error', (e) => {
  rec({ t: Date.now(), s: 'e', l: `No se pudo lanzar ${spec.cmd}: ${e.message}` });
  if (!child.pid) {
    rec({ t: Date.now(), s: 'x', code: -1, error: e.message });
    try { server.close(); fs.unlinkSync(sockPath); } catch {}
    process.exit(0);
  }
});

for (const sig of ['SIGHUP', 'SIGTERM', 'SIGINT']) process.on(sig, () => closeGracefully());
// cualquier fallo inesperado del runner deja constancia (el backend lo verá como fin del proceso, no como «proceso perdido» sin explicación)
process.on('uncaughtException', (e) => {
  try { rec({ t: Date.now(), s: 'x', code: -2, error: 'runner: ' + (e && e.message) }); } catch {}
  try { child.kill('SIGKILL'); } catch {}
  process.exit(1);
});
