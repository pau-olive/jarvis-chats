import type { AgentTarget, ChatSummary, Message } from '../../../shared/types';

export const AGENTS: AgentTarget[] = [
  {
    id: 'claude:personal', kind: 'claude', label: 'Claude · personal',
    models: [
      { id: 'claude-opus-5-5', label: 'Opus 5.5', default: true },
      { id: 'claude-sonnet-5-5', label: 'Sonnet 5.5' },
      { id: 'claude-fable-5-2', label: 'Fable 5.2' },
      { id: 'claude-fable-5-1', label: 'Fable 5.1' },
      { id: 'claude-haiku-5-5', label: 'Haiku 5.5' },
    ],
  },
  {
    id: 'claude:trabajo', kind: 'claude', label: 'Claude · trabajo',
    models: [
      { id: 'claude-opus-5-5', label: 'Opus 5.5', default: true },
      { id: 'claude-sonnet-5-5', label: 'Sonnet 5.5' },
      { id: 'claude-haiku-5-5', label: 'Haiku 5.5' },
    ],
  },
  {
    id: 'codex', kind: 'codex', label: 'Codex',
    models: [
      { id: 'gpt-5.5-codex', label: 'GPT-5.5 Codex', default: true },
      { id: 'gpt-5.5', label: 'GPT-5.5' },
      { id: 'gpt-5.5-mini', label: 'GPT-5.5 mini' },
    ],
  },
  {
    id: 'opencode', kind: 'opencode', label: 'IA local',
    models: [
      { id: 'pc/cybertiel-coder-35b', label: 'IA del PC (coder 35B)', default: true },
      { id: 'pc/qwen3.5-9b-unlocked', label: 'IA del PC (rápida 9B)' },
      { id: 'pc/qwen3.6-35b-unlocked', label: 'IA del PC (35B)' },
      { id: 'asus/qwen3.6-35b-a3b', label: 'IA del ASUS' },
    ],
  },
  { id: 'jarvis', kind: 'jarvis', label: 'Jarvis', models: [] },
];

const TITULOS = [
  'Revisar el cron de copias del servidor', 'Ideas para el vídeo de motion', 'Por qué Chrome se queda cargando',
  'Limpiar el disco C: sin romper nada', 'Script para sincronizar conversaciones', 'Comparar Qwen con el coder 35B',
  'Configurar Caddy con websockets', 'Práctica de K-means a mano', 'Factura del dominio de la web',
  'Arreglar el login de Google en Android', 'Optimizar consultas lentas de Postgres', 'Plantilla de CV en inglés',
  'Resumen de correos de la semana', 'Migrar el servicio a systemd', 'Error 502 al desplegar',
  'Exportar Excel con fórmulas', 'Parpadeo de monitores con Sunshine', 'Bot de Wallapop: diseño inicial',
  'Rotar claves de la API', 'Calendario de entregas del máster', 'Afinar el prompt del asistente',
  'Comprimir la APK por debajo de 50 MB', 'Revisar logs de nginx', 'Explicar React Server Components',
  'Montar Jellyfin en el ASUS', 'Contrato de alquiler: dudas', 'Receta de pan de masa madre',
  'Atajos de VS Code para Python', 'Por qué el WSL se come la RAM', 'Notebook de segmentación de clientes',
  'Traducir la landing al catalán', 'Generar iconos de la app', 'Auditoría de dependencias npm',
  'Plan de viaje a Lisboa', 'Webhook de Telegram para Jarvis', 'Pruebas e2e con Playwright',
];
// títulos que en el mock van a «Trabajo» (como si su cwd fuera de trabajo)
const DE_TRABAJO = /Excel|502|Postgres|claves de la API|landing|e2e|Caddy|nginx|dependencias|systemd|prompt del asistente/i;
const PREVIEWS = [
  'Listo: he dejado el servicio reiniciándose solo cada noche.', 'Te propongo tres opciones con sus pros y contras.',
  'El problema era un proceso zombi que retenía el puerto.', 'He subido los cambios a la rama local, sin push.',
  '¿Prefieres que lo haga ahora o lo dejo programado?', 'Compilado sin errores en 41 s.',
  'Aquí tienes el resumen en cinco puntos.', 'Ojo: hace falta reiniciar para que se aplique.',
];
const ORIGENES = ['PC (sincronizada)', 'PC (sincronizada)', 'PC (sincronizada)', 'Servidor', 'App'];

function prng(seed: number) {
  let s = seed >>> 0;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
}

const H = 3600_000;
const D = 24 * H;

export function generarChats(ahora: number): ChatSummary[] {
  const r = prng(7);
  const out: ChatSummary[] = [];
  for (let i = 0; i < 372; i++) {
    const x = r();
    const ag = AGENTS[x < 0.62 ? 0 : x < 0.72 ? 1 : x < 0.84 ? 2 : x < 0.94 ? 3 : 4];
    const edad = i < 4 ? i * 1.3 * H + 0.4 * H : i < 9 ? D + (i - 4) * 2 * H : Math.pow(i / 372, 1.6) * 200 * D + 2 * D + r() * D;
    const origen = ag.kind === 'claude' ? ORIGENES[Math.floor(r() * ORIGENES.length)] : r() < 0.6 ? 'App' : 'Servidor';
    const title = TITULOS[(i * 7 + Math.floor(r() * 5)) % TITULOS.length];
    out.push({
      id: `c${1000 + i}`,
      agent: ag.id,
      agentLabel: ag.label,
      model: ag.models.find((m) => m.default)?.id,
      title,
      preview: PREVIEWS[Math.floor(r() * PREVIEWS.length)],
      updatedAt: ahora - edad,
      status: 'idle',
      origin: origen,
      native: origen === 'PC (sincronizada)' && r() < 0.8,
      group: DE_TRABAJO.test(title) ? 'trabajo' : 'personal',
    });
  }
  return out;
}

const md1 = `El fallo viene de que el servicio arranca **antes** de que Postgres acepte conexiones, así que el primer \`connect()\` revienta y systemd lo da por muerto.

He hecho tres cambios:

1. Añadir \`After=\` y \`Wants=\` a la unidad para que espere a la base de datos.
2. Reintentos con espera exponencial en el arranque.
3. \`Restart=on-failure\` con un límite razonable.

\`\`\`ini
[Unit]
Description=Open Profit API
After=network-online.target postgresql.service
Wants=postgresql.service

[Service]
User=pauolive
ExecStart=/usr/bin/node /srv/openprofit/api/server.mjs
Restart=on-failure
RestartSec=5
\`\`\`

Y en el código, el reintento:

\`\`\`ts
export async function conectar(intentos = 6): Promise<Pool> {
  for (let i = 0; i < intentos; i++) {
    try {
      const pool = new Pool({ connectionString: process.env.DATABASE_URL });
      await pool.query('select 1');
      return pool;
    } catch (err) {
      const espera = 500 * 2 ** i;
      console.warn(\`Postgres no responde, reintento en \${espera} ms\`);
      await new Promise((r) => setTimeout(r, espera));
    }
  }
  throw new Error('Postgres no arrancó a tiempo');
}
\`\`\`

| Comprobación | Antes | Ahora |
| --- | --- | --- |
| Arranque en frío | Falla | OK en 2,1 s |
| Reinicio de Postgres | Se queda caído | Se recupera solo |

> Lo he probado reiniciando la máquina virtual dos veces. Si quieres, también lo dejo en el \`README\`.`;

const diff = `--- a/api/server.mjs
+++ b/api/server.mjs
@@ -12,9 +12,11 @@ import { conectar } from './db.mjs';
 const app = express();
-const pool = new Pool({ connectionString: process.env.DATABASE_URL });
+const pool = await conectar();
 
 app.get('/salud', async (_req, res) => {
-  res.json({ ok: true });
+  const { rows } = await pool.query('select now() as ahora');
+  res.json({ ok: true, ahora: rows[0].ahora });
 });`;

export function detalle(ahora: number): { chats: ChatSummary[]; messages: Record<string, Message[]> } {
  const t = (min: number) => ahora - min * 60_000;
  const chats: ChatSummary[] = [
    {
      id: 'demo-op', agent: 'claude:personal', agentLabel: 'Claude · personal', model: 'claude-opus-5-5',
      title: 'Open Profit no arranca tras reiniciar', preview: 'Necesito permiso para editar api/server.mjs',
      updatedAt: t(3), status: 'waiting_permission', origin: 'App', native: false, group: 'personal', activity: 'waiting',
    },
    {
      id: 'demo-run', agent: 'claude:personal', agentLabel: 'Claude · personal', model: 'claude-haiku-5-5',
      title: 'Revisar los logs del servidor de casa', preview: 'Leyendo /var/log/syslog…',
      updatedAt: t(1), status: 'running', origin: 'App', native: false, group: 'personal', activity: 'working',
    },
    {
      id: 'demo-fuera', agent: 'claude:personal', agentLabel: 'Claude · personal',
      title: 'Guionista de vídeos: notas a 0/80', preview: 'Ajusta el listón del guionista y vuelve a puntuar',
      updatedAt: t(2), status: 'idle', origin: 'PC (sincronizada)', native: true, group: 'personal', activity: 'elsewhere', activityHint: 'Modificada hace 1 min',
    },
    {
      id: 'demo-q', agent: 'claude:personal', agentLabel: 'Claude · personal', model: 'claude-sonnet-5-5',
      title: 'Organizar la práctica de clustering', preview: '¿Cómo quieres entregar la práctica?',
      updatedAt: t(18), status: 'waiting_answer', origin: 'Servidor', native: false, group: 'personal', activity: 'waiting',
    },
    {
      id: 'demo-ia', agent: 'opencode', agentLabel: 'IA local', model: 'pc/cybertiel-coder-35b',
      title: 'Refactor del scraper de precios', preview: 'Despertando el modelo…',
      updatedAt: t(40), status: 'waking_model', origin: 'App', native: false, group: 'personal', activity: 'working',
    },
    {
      id: 'demo-j', agent: 'jarvis', agentLabel: 'Jarvis', title: 'Qué tengo mañana',
      preview: 'Mañana tienes clase a las 9:00 y la revisión con Adán a las 12:30.',
      updatedAt: t(12), status: 'idle', origin: 'App', native: false, group: 'personal', activity: 'open',
    },
    {
      id: 'demo-err', agent: 'codex', agentLabel: 'Codex', model: 'gpt-5.5-codex',
      title: 'Tests de la extensión de Chrome', preview: 'El proceso de Codex terminó inesperadamente.',
      updatedAt: t(150), status: 'error', origin: 'App', native: false, group: 'personal',
    },
  ];
  const messages: Record<string, Message[]> = {
    'demo-op': [
      {
        id: 'sa0', role: 'assistant', createdAt: t(12), parts: [
          { type: 'text', text: 'Lanzo tres subagentes en segundo plano para revisarlo en paralelo.' },
          { type: 'tool', toolId: 'sa-1', name: 'Agent', title: 'Agent · Revisar logs de la API', input: { description: 'Revisar logs de la API', prompt: 'Revisa los logs de open_profit_backend_v2 desde el último reinicio y dime por qué no arranca.\n\nMira journalctl y docker logs.' }, status: 'running', steps: [
            { kind: 'text', title: 'Voy a mirar primero los **logs del contenedor** desde el reinicio.' },
            { id: 's1', kind: 'tool', title: 'Bash · docker logs open_profit_backend_v2 --since 1h', status: 'done' },
            { kind: 'text', title: 'Hay un error de conexión a Postgres: `connection refused` en el puerto 6432 (pgbouncer).' },
            { id: 's2', kind: 'tool', title: 'Bash · docker ps --filter name=pgbouncer', status: 'running' },
          ] },
          { type: 'tool', toolId: 'sa-2', name: 'Agent', title: 'Agent · Comprobar Postgres', input: { description: 'Comprobar Postgres', prompt: 'Comprueba que Postgres de Open Profit acepta conexiones.', subagent_type: 'Explore' }, status: 'running', steps: [
            { id: 's3', kind: 'tool', title: 'Bash · pg_isready -h 127.0.0.1', status: 'running' },
          ] },
          { type: 'tool', toolId: 'sa-3', name: 'Agent', title: 'Agent · Revisar el disco', input: { description: 'Revisar el disco', prompt: 'Mira si el disco está lleno.' }, status: 'done', output: 'El disco tiene 156 GB libres: no es el problema.', steps: [
            { id: 's4', kind: 'tool', title: 'Bash · df -h', status: 'done' },
          ] },
        ],
      },
      { id: 'u1', role: 'user', createdAt: t(9), parts: [{ type: 'text', text: 'Después de reiniciar el servidor, la API de Open Profit no vuelve a arrancar. ¿Lo miras?' }] },
      {
        id: 'a1', role: 'assistant', createdAt: t(8), parts: [
          { type: 'thinking', text: 'Primero miro el estado de la unidad de systemd y los últimos logs. Si falla al conectar a Postgres justo al arrancar, probablemente sea un problema de orden de arranque y no del código en sí.' },
          { type: 'tool', toolId: 't1', name: 'Bash', title: 'Ejecutó `systemctl status openprofit-api`', input: { command: 'systemctl status openprofit-api --no-pager' }, status: 'done', output: '× openprofit-api.service - Open Profit API\n     Loaded: loaded (/etc/systemd/system/openprofit-api.service; enabled)\n     Active: failed (Result: exit-code) since dom 2026-11-09 08:02:14 CET\n    Process: 1187 ExecStart=/usr/bin/node server.mjs (code=exited, status=1/FAILURE)' },
          { type: 'tool', toolId: 't2', name: 'Bash', title: 'Ejecutó `journalctl -u openprofit-api -n 20`', input: { command: 'journalctl -u openprofit-api -n 20 --no-pager' }, status: 'done', output: 'Error: connect ECONNREFUSED 127.0.0.1:5432\n    at TCPConnectWrap.afterConnect [as oncomplete] (node:net:1611:16)' },
          { type: 'tool', toolId: 't3', name: 'Read', title: 'Leyó api/server.mjs', input: { file_path: '/srv/openprofit/api/server.mjs' }, status: 'done', output: '1  import express from "express";\n2  import { Pool } from "pg";\n…' },
          { type: 'tool', toolId: 't4', name: 'Grep', title: 'Buscó «DATABASE_URL» en 14 archivos', input: { pattern: 'DATABASE_URL' }, status: 'error', output: 'grep: /srv/openprofit/.env: Permiso denegado' },
          { type: 'permission', requestId: 'p0', tool: 'Edit', title: 'Editar /etc/systemd/system/openprofit-api.service', status: 'allowed' },
          { type: 'tool', toolId: 't5', name: 'Edit', title: 'Editó openprofit-api.service', input: { file_path: '/etc/systemd/system/openprofit-api.service' }, status: 'done', output: 'Añadidas 3 líneas, eliminada 1' },
          { type: 'text', text: md1 },
        ],
      },
      { id: 'u2', role: 'user', createdAt: t(5), parts: [{ type: 'text', text: 'Perfecto. Aplica también el reintento en el código, que no quiero sustos.' }] },
      {
        id: 'a2', role: 'assistant', createdAt: t(4), parts: [
          { type: 'text', text: 'Vale, cambio la creación del pool por la función con reintentos. Es este cambio:' },
          { type: 'permission', requestId: 'p1', tool: 'Edit', title: 'Editar api/server.mjs', detail: '/srv/openprofit/api/server.mjs', diff, status: 'pending' },
        ],
      },
    ],
    'demo-q': [
      { id: 'q-u1', role: 'user', createdAt: t(22), parts: [{ type: 'text', text: 'Ayúdame a organizar la práctica de clustering de clientes del máster.' }] },
      {
        id: 'q-a1', role: 'assistant', createdAt: t(19), parts: [
          { type: 'text', text: 'Antes de empezar necesito un par de decisiones tuyas para no rehacer trabajo luego:' },
          {
            type: 'question', requestId: 'q1', status: 'pending', questions: [
              {
                header: 'Formato', question: '¿Cómo quieres entregar la práctica?', options: [
                  { label: 'Notebook + PDF', description: 'El notebook ejecutado y un PDF con tu estilo de siempre.' },
                  { label: 'Solo PDF', description: 'Más rápido; el código va como anexo.' },
                  { label: 'Solo notebook', description: 'Ideal si el profesor corrige ejecutando.' },
                ],
              },
              {
                header: 'Análisis', question: '¿Qué apartados incluyo?', multiSelect: true, options: [
                  { label: 'Método del codo', description: 'Para justificar el número de clústeres.' },
                  { label: 'Silhouette', description: 'Calidad de la separación entre grupos.' },
                  { label: 'PCA en 2D', description: 'Gráfico para visualizar los segmentos.' },
                  { label: 'Perfil de cada segmento' },
                ],
              },
            ],
          },
        ],
      },
    ],
    'demo-ia': [
      { id: 'i-u1', role: 'user', createdAt: t(41), parts: [{ type: 'text', text: 'Refactoriza el scraper de precios para que use asyncio.' }] },
    ],
    'demo-j': [
      { id: 'j-u1', role: 'user', createdAt: t(96), parts: [{ type: 'text', text: '¿Qué tengo mañana?' }] },
      { id: 'j-a1', role: 'assistant', createdAt: t(95), parts: [{ type: 'text', text: 'Mañana, **martes 10**:\n\n- **9:00** · Clase de Big Data (presencial).\n- **12:30** · Revisión con Adán del informe del equipo.\n- **18:00** · Recordatorio: entregar la práctica de K-means.\n\n¿Quieres que te avise media hora antes de cada cosa?' }] },
      { id: 'j-u2', role: 'user', createdAt: t(94), parts: [{ type: 'text', text: 'Sí, por Telegram.' }] },
      { id: 'j-a2', role: 'assistant', createdAt: t(94), parts: [{ type: 'tool', toolId: 'j1', name: 'cron.add', title: 'Programó 3 recordatorios', input: { canal: 'telegram', avisos: ['08:30', '12:00', '17:30'] }, status: 'done', output: 'ok' }, { type: 'text', text: 'Hecho. Te escribiré por Telegram a las 8:30, 12:00 y 17:30.' }] },
    ],
    'demo-err': [
      { id: 'e-u1', role: 'user', createdAt: t(152), parts: [{ type: 'text', text: 'Pasa los tests de la extensión y dime cuáles fallan.' }] },
      {
        id: 'e-a1', role: 'assistant', createdAt: t(151), parts: [
          { type: 'tool', toolId: 'e1', name: 'shell', title: 'Ejecutó `npm test`', input: { command: 'npm test' }, status: 'error', output: 'FAIL  src/bsr.test.ts\n  ● estimarVentas › devuelve 0 para BSR vacío\n    expect(received).toBe(expected)\n    Expected: 0\n    Received: NaN' },
          { type: 'error', text: 'El proceso de Codex terminó inesperadamente (código 137). Puede que el servidor se quedara sin memoria. Escribe de nuevo para retomarlo.' },
        ],
      },
    ],
  };
  return { chats, messages };
}

export function conversacionGenerica(c: ChatSummary): Message[] {
  const base = c.updatedAt - 6 * 60_000;
  return [
    { id: `${c.id}-u1`, role: 'user', createdAt: base, parts: [{ type: 'text', text: `${c.title}. ¿Me echas una mano?` }] },
    {
      id: `${c.id}-a1`, role: 'assistant', createdAt: base + 60_000, parts: [
        { type: 'text', text: `Claro. Para **${c.title.toLowerCase()}** lo más sensato es ir por partes:\n\n1. Ver el estado actual sin tocar nada.\n2. Proponer el cambio mínimo.\n3. Probarlo y dejarlo documentado.\n\n¿Empiezo por el primer paso?` },
      ],
    },
    { id: `${c.id}-u2`, role: 'user', createdAt: base + 3 * 60_000, parts: [{ type: 'text', text: 'Sí, adelante.' }] },
    { id: `${c.id}-a2`, role: 'assistant', createdAt: base + 5 * 60_000, parts: [{ type: 'text', text: c.preview ?? 'Hecho.' }] },
  ];
}
