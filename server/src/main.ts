// Punto de entrada del backend de Jarvis Chats.
import { config } from './config.ts';
import { loadAdapters, listTargets } from './adapters/index.ts';
import { history } from './history.ts';
import { chats } from './chats.ts';
import { startHttp } from './http.ts';
import { searchIndex } from './search.ts';
import { startTitulos } from './titulos.ts';
import { startSalida } from './salida.ts';

process.on('unhandledRejection', (e) => console.error('[unhandledRejection]', e));
process.on('uncaughtException', (e) => console.error('[uncaughtException]', e));

async function main() {
  if (!config.password && !config.tokens.length) console.warn('[main] AVISO: faltan JC_PASSWORD o JC_TOKENS: el login no funcionará');
  startSalida();
  await loadAdapters();
  listTargets().catch(() => {});
  await chats.init();
  history.start();
  searchIndex.start();
  startTitulos();
  startHttp();
}

for (const sig of ['SIGTERM', 'SIGINT'] as const) process.on(sig, () => { try { chats.flushAll(); } finally { process.exit(0); } });

main().catch((e) => { console.error('[main] fallo al arrancar', e); process.exit(1); });
