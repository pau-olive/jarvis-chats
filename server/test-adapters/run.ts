// Banco de pruebas de los adaptadores codex / opencode / jarvis contra el CLI REAL, con un ctx falso.
// Se ejecuta en el servidor (con los CLI instalados):
//   node --experimental-strip-types server/test-adapters/run.ts <codex|opencode|jarvis> [opciones] -- "mensaje 1" "mensaje 2"…
// Opciones:
//   --model ID          modelo del chat (opencode: asus/qwen3.6-35b-a3b para no cargar el PC)
//   --cwd DIR           cwd del chat (por defecto /tmp)
//   --resume NATIVEID   retomar ese hilo/sesión
//   --perm allow|allow_always|deny   respuesta automática a las tarjetas de permiso (por defecto allow)
//   --answer TEXTO      respuesta automática a las preguntas (por defecto la 1.ª opción)
//   --interrupt MS      interrumpir el primer turno a los MS ms
//   --targets           solo listTargets
//   --threads           solo listNativeThreads (codex)
//   --history ID        solo loadHistory(nativeId)
//   --timeout S         tiempo máx. por turno (por defecto 300 s)
// En cada línea se hace un viaje JSON del ctx.state (como el núcleo, que lo persiste) para comprobar que es serializable.
import { spawn } from 'node:child_process';
import type { AdapterCtx, AgentAdapter, ChatRecord, ChatStatus, Message } from '../../shared/types.ts';

const argv = process.argv.slice(2);
const agent = argv[0];
const opt = (k: string) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : undefined; };
const flag = (k: string) => argv.includes(k);
const sep = argv.indexOf('--');
const msgs = sep >= 0 ? argv.slice(sep + 1) : [];

const mod: any = await import(`../src/adapters/${agent}.ts`);
const ad: AgentAdapter & Record<string, any> = mod.default;
const t0 = Date.now();
const ts = () => `[${((Date.now() - t0) / 1000).toFixed(1).padStart(6)}s]`;

if (flag('--targets')) { console.log(JSON.stringify(await ad.listTargets(), null, 1)); process.exit(0); }
if (flag('--threads')) { const r = await mod.listNativeThreads({ limit: 10 }); console.log(JSON.stringify(r, null, 1)); process.exit(0); }
if (opt('--history')) {
  const h = await ad.loadHistory!({ nativeId: opt('--history') } as ChatRecord);
  for (const m of h) console.log(m.role, JSON.stringify(m.parts).slice(0, 300));
  process.exit(0);
}

const chat: ChatRecord = {
  id: 'test-' + Date.now().toString(36), agent, kind: ad.kind, model: opt('--model'), nativeId: opt('--resume'),
  title: 'Prueba', cwd: opt('--cwd') || '/tmp', createdAt: Date.now(), updatedAt: Date.now(), status: 'idle', archived: false, origin: 'App',
};
const spec = ad.command(chat);
console.log(ts(), 'LANZA', spec.cmd, spec.args.join(' '), JSON.stringify(spec.env).slice(0, 200), 'cwd', spec.cwd);
const p = spawn(spec.cmd, spec.args, { cwd: spec.cwd, env: { ...process.env, ...spec.env }, stdio: ['pipe', 'pipe', 'pipe'] });

let status: ChatStatus = 'idle';
const messages = new Map<string, Message>();
let state: Record<string, unknown> = {};
const ctx: AdapterCtx = {
  chatId: chat.id, chat,
  write(line) { if (process.env.SHOW_IO) console.log(ts(), '>>', line.slice(0, 300)); p.stdin.write(line + '\n'); },
  emit(ev) {
    if (ev.type === 'message.delta') {
      const m = messages.get(ev.messageId); const part: any = m?.parts[ev.partIndex];
      if (!part) console.log(ts(), '!! delta sin parte', ev.messageId, ev.partIndex); else part.text += ev.text;
      process.stdout.write(ev.text.replace(/\n/g, '⏎'));
      return;
    }
    if (ev.type === 'title') { console.log('\n' + ts(), 'TÍTULO', ev.title); return; }
    const m = structuredClone(ev.message);
    messages.set(m.id, m);
    console.log('\n' + ts(), 'UPSERT', m.role, m.id, m.parts.map((x: any) => x.type === 'text' || x.type === 'thinking' ? `${x.type}(${JSON.stringify(x.text.slice(0, 60))})` : x.type === 'tool' ? `tool[${x.status}] ${x.title}${x.output ? ` → ${JSON.stringify(x.output.slice(0, 80))}` : ''}` : x.type === 'permission' ? `perm[${x.status}] ${x.title}${x.detail ? ` (${x.detail.slice(0, 60)})` : ''}${x.diff ? ' +diff' : ''}` : x.type === 'question' ? `question[${x.status}] ${JSON.stringify(x.questions).slice(0, 120)}` : `${x.type}: ${(x as any).text}`).join(' | '));
    // respuestas automáticas
    for (const x of m.parts as any[]) {
      if (x.type === 'permission' && x.status === 'pending' && !answered.has(x.requestId)) {
        answered.add(x.requestId);
        const d = (opt('--perm') || 'allow') as any;
        setTimeout(() => { console.log(ts(), 'RESPONDE permiso', x.requestId, d); ad.respondPermission(x.requestId, d, ctx); }, 500);
      }
      if (x.type === 'question' && x.status === 'pending' && !answered.has(x.requestId)) {
        answered.add(x.requestId);
        const ans: Record<string, string> = {};
        for (const q of x.questions) ans[q.question] = opt('--answer') || q.options[0]?.label || 'sí';
        setTimeout(() => { console.log(ts(), 'RESPONDE pregunta', JSON.stringify(ans)); ad.respondQuestion(x.requestId, ans, ctx); }, 500);
      }
    }
  },
  setNativeId(id) { chat.nativeId = id; console.log('\n' + ts(), 'NATIVE_ID', id); },
  setStatus(s, d) { if (s !== status || d) console.log('\n' + ts(), 'STATUS', s, d ?? ''); status = s; },
  get state() { return state; },
};
const answered = new Set<string>();

let buf = '';
p.stdout.setEncoding('utf8');
p.stdout.on('data', (d: string) => {
  buf += d;
  let i;
  while ((i = buf.indexOf('\n')) >= 0) {
    const l = buf.slice(0, i); buf = buf.slice(i + 1);
    if (process.env.SHOW_IO) console.log(ts(), '<<', l.slice(0, 300));
    ad.onOutput(l, ctx);
    state = JSON.parse(JSON.stringify(state)); // como el núcleo: persistido en JSON
  }
});
let stderrTail: string[] = [];
p.stderr.setEncoding('utf8');
p.stderr.on('data', (d: string) => { stderrTail.push(...d.split('\n').filter(Boolean)); stderrTail = stderrTail.slice(-10); });
p.on('exit', (c) => { console.log('\n' + ts(), 'PROCESO TERMINÓ', c, '\nstderr:', stderrTail.join('\n')); });

ad.onStart?.(ctx);
const waitIdle = (ms: number) => new Promise<void>((res) => {
  const t1 = Date.now();
  const iv = setInterval(() => {
    const st: any = state;
    const idle = (status === 'idle' || status === 'error') && !st.busy;
    if ((idle && Date.now() - t1 > 1500) || Date.now() - t1 > ms) { clearInterval(iv); res(); }
  }, 300);
});
const turnMs = Number(opt('--timeout') || 300) * 1000;
for (const [k, text] of msgs.entries()) {
  console.log('\n' + ts(), 'ENVÍA', JSON.stringify(text));
  ad.sendUserMessage(text, ctx);
  if (k === 0 && opt('--interrupt')) setTimeout(() => { console.log('\n' + ts(), 'INTERRUMPE'); ad.interrupt(ctx); }, Number(opt('--interrupt')));
  await new Promise((r) => setTimeout(r, 1000));
  await waitIdle(turnMs);
}
if (!msgs.length) await new Promise((r) => setTimeout(r, 8000));
console.log('\n' + ts(), 'FIN. nativeId=', chat.nativeId, 'status=', status);
console.log('MENSAJES FINALES:');
for (const m of messages.values()) console.log(' ', m.role, JSON.stringify(m.parts).slice(0, 400));
p.stdin.end();
setTimeout(() => { p.kill('SIGTERM'); process.exit(0); }, 1500);
