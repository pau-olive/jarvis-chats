// Pruebas sin CLI: alimenta líneas sintéticas a los adaptadores y comprueba los eventos.
//   node --experimental-strip-types server/test-adapters/fake.ts
// (La prueba de Jarvis consulta el puerto 18789 local, el del gateway de OpenClaw, para elegir el mensaje.)
import assert from 'node:assert/strict';
import os from 'node:os';
// las tarjetas de permiso solo existen en modo «preguntar»; estado en una carpeta temporal
process.env.JC_PERMISOS ??= 'preguntar';
process.env.JC_DATA_DIR ??= `${os.tmpdir()}/jarvis-chats-test`;
import type { AdapterCtx, AgentAdapter, ChatRecord, ChatStatus, Message } from '../../shared/types.ts';

function harness(ad: AgentAdapter, chat: Partial<ChatRecord> = {}) {
  const written: any[] = [];
  const msgs = new Map<string, Message>();
  const statuses: [ChatStatus, string | undefined][] = [];
  let state: Record<string, unknown> = {};
  const c = { id: 't', agent: ad.kind, kind: ad.kind, title: '', cwd: '/tmp', createdAt: 0, updatedAt: 0, status: 'idle', archived: false, origin: 'App', ...chat } as ChatRecord;
  const ctx: AdapterCtx = {
    chatId: 't', chat: c,
    write: (l) => written.push(JSON.parse(l)),
    emit: (ev) => {
      if (ev.type === 'message.upsert') msgs.set(ev.message.id, structuredClone(ev.message));
      else if (ev.type === 'message.delta') { const p: any = msgs.get(ev.messageId)!.parts[ev.partIndex]; p.text += ev.text; }
    },
    setNativeId: (id) => { c.nativeId = id; },
    setStatus: (s, d) => statuses.push([s, d]),
    get state() { return state; },
  };
  const feed = (o: unknown) => { ad.onOutput(JSON.stringify(o), ctx); state = JSON.parse(JSON.stringify(state)); };
  const last = (m: string) => [...written].reverse().find((w) => w.method === m);
  return { ctx, written, msgs, statuses, feed, last, chat: c };
}
const tick = (ms = 50) => new Promise((r) => setTimeout(r, ms));

// ---------------- Codex: pregunta (requestUserInput), permiso «permitir siempre», error de turno
{
  const ad = (await import('../src/adapters/codex.ts')).default;
  const h = harness(ad);
  ad.onStart!(h.ctx);
  ad.sendUserMessage('hola', h.ctx);
  h.feed({ id: h.last('initialize').id, result: {} });
  assert.ok(h.written.some((w) => w.method === 'initialized'));
  h.feed({ id: h.last('thread/start').id, result: { thread: { id: 'th1' }, model: 'gpt-x' } });
  assert.equal(h.chat.nativeId, 'th1');
  const ts = h.last('turn/start');
  assert.equal(ts.params.input[0].text, 'hola');
  h.feed({ id: ts.id, result: { turn: { id: 'tu1' } } });
  h.feed({ method: 'item/agentMessage/delta', params: { threadId: 'th1', turnId: 'tu1', itemId: 'm1', delta: 'Hola ' } });
  h.feed({ method: 'item/agentMessage/delta', params: { threadId: 'th1', turnId: 'tu1', itemId: 'm1', delta: 'Pau' } });
  h.feed({ method: 'item/tool/requestUserInput', id: 7, params: { threadId: 'th1', turnId: 'tu1', itemId: 'q', questions: [{ id: 'color', header: 'Color', question: '¿Qué color?', isOther: false, isSecret: false, options: [{ label: 'Rojo', description: '' }, { label: 'Azul', description: '' }] }] } });
  const qPart: any = [...h.msgs.values()].at(-1)!.parts.find((p) => p.type === 'question');
  assert.equal(qPart.questions[0].options[1].label, 'Azul');
  assert.equal(h.statuses.at(-1)![0], 'waiting_answer');
  ad.respondQuestion(qPart.requestId, { '¿Qué color?': 'Azul' }, h.ctx);
  const ans = h.written.find((w) => w.id === 7);
  assert.deepEqual(ans.result, { answers: { color: { answers: ['Azul'] } } });
  h.feed({ method: 'item/started', params: { threadId: 'th1', turnId: 'tu1', item: { type: 'fileChange', id: 'f1', status: 'inProgress', changes: [{ path: '/tmp/app.ts', kind: { type: 'update', move_path: null }, diff: '@@ -1 +1 @@\n-a\n+b' }] } } });
  h.feed({ method: 'item/fileChange/requestApproval', id: 8, params: { threadId: 'th1', turnId: 'tu1', itemId: 'f1', startedAtMs: 0 } });
  const perm: any = [...h.msgs.values()].at(-1)!.parts.find((p) => p.type === 'permission');
  assert.equal(perm.title, 'Quiere editar app.ts');
  assert.ok(perm.diff.includes('+b'));
  ad.respondPermission(perm.requestId, 'allow_always', h.ctx);
  assert.equal(h.written.find((w) => w.id === 8).result.decision, 'acceptForSession');
  h.feed({ method: 'turn/completed', params: { threadId: 'th1', turn: { id: 'tu1', status: 'failed', error: { message: 'You have hit your usage limit', codexErrorInfo: 'usageLimitExceeded' } } } });
  const fin = [...h.msgs.values()].at(-1)!;
  assert.equal((fin.parts[0] as any).text, 'Hola Pau');
  assert.ok((fin.parts.at(-1) as any).text.includes('límite de uso'));
  assert.equal(h.statuses.at(-1)![0], 'error');
  console.log('codex (sintético): OK');
}

// ---------------- OpenCode: plan, diff en permiso, modelo por defecto, cancelación
{
  const oc = await import('../src/adapters/opencode.ts');
  const ad = oc.default;
  const h = harness(ad);
  assert.equal(JSON.parse(ad.command(h.chat).env.OPENCODE_CONFIG_CONTENT).model, oc.DEFAULT_MODEL);
  ad.onStart!(h.ctx);
  ad.sendUserMessage('hola', h.ctx);
  h.feed({ jsonrpc: '2.0', id: h.last('initialize').id, result: { protocolVersion: 1 } });
  h.feed({ jsonrpc: '2.0', id: h.last('session/new').id, result: { sessionId: 's1', configOptions: [{ id: 'model', currentValue: 'opencode/big-pickle' }] } });
  const set = h.last('session/set_config_option');
  assert.equal(set.params.value, oc.DEFAULT_MODEL); // nunca la nube por defecto
  assert.ok(!h.last('session/prompt'));
  h.feed({ jsonrpc: '2.0', id: set.id, result: {} });
  const pr = h.last('session/prompt');
  assert.ok(pr);
  h.feed({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 's1', update: { sessionUpdate: 'plan', entries: [{ content: 'Paso 1', status: 'completed' }, { content: 'Paso 2', status: 'pending' }] } } });
  h.feed({ jsonrpc: '2.0', id: 3, method: 'session/request_permission', params: { sessionId: 's1', toolCall: { toolCallId: 'e1', title: 'edit', kind: 'edit', rawInput: { filePath: '/tmp/x.ts' }, content: [{ type: 'diff', path: '/tmp/x.ts', oldText: 'a\nb', newText: 'a\nc' }] }, options: [{ optionId: 'once', kind: 'allow_once', name: 'Allow' }, { optionId: 'always', kind: 'allow_always', name: 'Always' }, { optionId: 'reject', kind: 'reject_once', name: 'Reject' }] } });
  const m = [...h.msgs.values()].at(-1)!;
  assert.match((m.parts[0] as any).output, /\[x\] Paso 1/);
  const perm: any = m.parts.find((p) => p.type === 'permission');
  assert.equal(perm.title, 'Quiere editar x.ts');
  assert.ok(perm.diff.includes('-b') && perm.diff.includes('+c'));
  ad.interrupt(h.ctx);
  assert.deepEqual(h.written.find((w) => w.id === 3).result, { outcome: { outcome: 'cancelled' } });
  assert.ok(h.last('session/cancel'));
  h.feed({ jsonrpc: '2.0', id: pr.id, result: { stopReason: 'cancelled' } });
  assert.equal(h.statuses.at(-1)![0], 'idle');
  console.log('opencode (sintético): OK');
}

// ---------------- Jarvis: error 429 del proveedor / gateway caído
{
  const ad = (await import('../src/adapters/jarvis.ts')).default;
  const h = harness(ad, { cwd: os.homedir() });
  ad.onStart!(h.ctx);
  ad.sendUserMessage('hola', h.ctx);
  h.feed({ jsonrpc: '2.0', id: h.last('initialize').id, result: { protocolVersion: 1 } });
  assert.deepEqual(h.last('session/new').params.mcpServers, []);
  h.feed({ jsonrpc: '2.0', id: h.last('session/new').id, result: { sessionId: 'j1' } });
  const pr = h.last('session/prompt');
  h.feed({ jsonrpc: '2.0', id: pr.id, error: { code: -32603, message: 'Internal error: 429 Too Many Requests from provider' } });
  await tick(2500);
  const err: any = [...h.msgs.values()].at(-1)!.parts.at(-1);
  console.log('  mensaje de error mostrado:', err.text.split('\n')[0]);
  assert.equal(err.type, 'error');
  assert.ok(/429|gateway/.test(err.text));
  assert.equal(h.statuses.at(-1)![0], 'error');
  console.log('jarvis (sintético): OK');
}
process.exit(0);
