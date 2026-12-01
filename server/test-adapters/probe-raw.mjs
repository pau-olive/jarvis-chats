// Sonda JSON-RPC cruda: lanza un CLI por stdio, manda una secuencia de peticiones y vuelca TODO lo que llega.
// Uso: node probe-raw.mjs <script.json> -- cmd args...
//  script.json: [{"send":{...}} | {"waitId":N} | {"waitMethod":"turn/completed"} | {"sleep":ms} | {"replyLast":"method", "result":{...}}]
// Variables: en "send", la cadena "$THREAD" se sustituye por el último threadId/sessionId visto.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
const sep = process.argv.indexOf('--');
const script = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const [cmd, ...args] = process.argv.slice(sep + 1);
const p = spawn(cmd, args, { stdio: ['pipe', 'pipe', 'pipe'], env: process.env });
let buf = ''; const seen = []; let waiters = []; let thread = null;
const maxLen = Number(process.env.PROBE_MAXLEN || 1500);
p.stdout.on('data', d => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { const l = buf.slice(0, i); buf = buf.slice(i + 1); if (!l.trim()) continue; console.log('<<', l.length > maxLen ? l.slice(0, maxLen) + '…[' + l.length + ']' : l); try { const m = JSON.parse(l); seen.push(m); const t = m.result?.thread?.id || m.result?.sessionId || m.params?.threadId; if (t && !thread) thread = t; } catch {} waiters.forEach(w => w()); } });
p.stderr.on('data', d => process.stderr.write('ERR ' + d));
p.on('exit', c => { console.log('EXIT', c); process.exit(0); });
const until = (pred, ms = 300000) => new Promise((res, rej) => { const t0 = Date.now(); const chk = () => { const m = seen.find(pred); if (m) { waiters = waiters.filter(x => x !== chk); res(m); } else if (Date.now() - t0 > ms) rej(new Error('timeout')); }; waiters.push(chk); chk(); const iv = setInterval(() => { chk(); if (Date.now() - t0 > ms) clearInterval(iv); }, 1000); });
for (const step of script) {
  if (step.send) { const s = JSON.stringify(step.send).replaceAll('$THREAD', thread ?? ''); console.log('>>', s); p.stdin.write(s + '\n'); }
  else if (step.waitId != null) { try { await until(m => m.id === step.waitId && !m.method, step.ms); } catch (e) { console.log('!! timeout id', step.waitId); } }
  else if (step.waitMethod) { try { await until(m => m.method === step.waitMethod, step.ms); } catch (e) { console.log('!! timeout', step.waitMethod); } }
  else if (step.sleep) await new Promise(r => setTimeout(r, step.sleep));
  else if (step.replyPerm) { const m = [...seen].reverse().find(x => x.method === 'session/request_permission' && x.id != null); if (m) { const o = m.params.options.find(o => o.kind === step.replyPerm) || m.params.options[0]; const s = JSON.stringify({ jsonrpc: '2.0', id: m.id, result: { outcome: { outcome: 'selected', optionId: o.optionId } } }); console.log('>>', s); p.stdin.write(s + '\n'); } }
  else if (step.replyLast) { const m = [...seen].reverse().find(x => x.method === step.replyLast && x.id != null); if (m) { const s = JSON.stringify({ jsonrpc: '2.0', id: m.id, result: step.result }); console.log('>>', s); p.stdin.write(s + '\n'); } }
}
p.stdin.end(); setTimeout(() => { p.kill(); process.exit(0); }, 2000);
