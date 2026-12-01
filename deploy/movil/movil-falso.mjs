// móvil falso para probar el canal: se conecta como la APK y contesta comandos
import WebSocket from 'ws';
import fs from 'node:fs';
import crypto from 'node:crypto';
// JC_BASE / JC_TOKEN: para probar contra un backend de pruebas en vez del de verdad
const tok = process.env.JC_TOKEN || fs.readFileSync(process.env.HOME + '/.config/jarvis-chats/token', 'utf8').trim();
const BASE = process.env.JC_BASE || 'http://127.0.0.1:3330';
const ws = new WebSocket(`${BASE.replace(/^http/, 'ws')}/api/movil/ws?token=${encodeURIComponent(tok)}&dispositivo=Falso-Prueba`);
ws.on('open', () => { ws.send(JSON.stringify({ type: 'hola', info: { nombre: 'Falso Prueba', android: '15' } })); console.log('conectado'); });
ws.on('message', async (d) => {
  const j = JSON.parse(String(d));
  if (j.type === 'aviso') { console.log('AVISO', JSON.stringify({ chat: j.chat, titulo: j.titulo, ok: j.ok })); return; }
  if (j.type !== 'cmd') return;
  const res = (ok, data, error) => ws.send(JSON.stringify({ type: 'res', id: j.id, ok, data, error }));
  try {
    if (j.cmd === 'info') return res(true, { movil: 'Falso', bateria: { nivel: 77 } });
    if (j.cmd === 'captura') return res(true, { tipo: 'captura', ancho: 2, alto: 2, b64: fs.readFileSync(process.env.PNG).toString('base64') });
    if (j.cmd === 'lento') return setTimeout(() => res(true, { texto: 'tarde' }), 4000);
    if (j.cmd === 'poner') {
      const r = await fetch(j.args.url); const b = Buffer.from(await r.arrayBuffer());
      return res(true, { texto: 'md5 ' + crypto.createHash('md5').update(b).digest('hex') + ' bytes ' + b.length });
    }
    if (j.cmd === 'traer') {
      const b = fs.readFileSync(j.args.ruta);
      const r = await fetch(`${BASE}/api/movil/subir?name=${encodeURIComponent('desde-movil.bin')}`, { method: 'POST', body: b, headers: { Authorization: 'Bearer ' + tok } });
      const x = await r.json(); return res(true, { texto: 'Copiado al servidor: ' + x.ruta, ruta: x.ruta });
    }
    if (j.cmd === 'morir') { process.exit(0); }
    res(false, null, 'Comando desconocido: ' + j.cmd);
  } catch (e) { res(false, null, String(e)); }
});
ws.on('close', (c) => { console.log('cerrado', c); process.exit(0); });
