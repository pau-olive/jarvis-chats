/**
 * Selección múltiple de la lista (mantener pulsado), a 390 px táctil y a 1280 px.
 *
 * NO toca los chats de Pau: se prueba contra una instancia aparte del backend, con HOME y datos
 * propios, que sirve esta misma web ya construida. Desde la raíz del repo:
 *
 *   cd web && npm run build
 *   cd ../server && HOME=/tmp/jc-home JC_PORT=3345 JC_PASSWORD=test JC_TOKENS=tok-test \
 *     JC_HOST=127.0.0.1 JC_TMUX_SOCKET=jc-test node --experimental-strip-types \
 *     --import ./src/register.mjs src/main.ts
 *   node web/scripts/prueba-multiseleccion.mjs      (necesita playwright y chromium)
 *
 * El propio script crea los 5 chats de prueba por la API y los borra al final.
 */
import { chromium } from 'playwright';

const BASE = 'http://localhost:3345';
const TOK = 'tok-test';
const CAP = process.env.JC_CAPTURAS || '/tmp/capturas-multiseleccion';
const api = async (m, p, b) => {
  const r = await fetch(BASE + p, { method: m, headers: { Authorization: `Bearer ${TOK}`, 'Content-Type': 'application/json' }, body: b ? JSON.stringify(b) : undefined });
  const t = await r.text();
  return t ? JSON.parse(t) : null;
};
const estado = async () => (await api('GET', '/api/chats?archived=0')).items
  .map((c) => ({ t: c.title, g: c.group, p: !!c.pinned })).sort((a, b) => a.t.localeCompare(b.t));

/** deja la instancia de pruebas con 5 chats recién creados por la API */
async function prepararDatos() {
  for (const a of [0, 1]) {
    for (const c of (await api('GET', `/api/chats?archived=${a}`)).items) await api('DELETE', `/api/chats/${c.id}`);
  }
  for (let i = 5; i >= 1; i--) {
    const c = await api('POST', '/api/chats', { agent: 'claude:principal' });
    await api('PATCH', `/api/chats/${c.id}`, { title: `Prueba multisel ${i}` });
  }
}
await prepararDatos();

const ok = [];
const fallos = [];
const comprobar = (cond, msg) => { (cond ? ok : fallos).push(msg); console.log(`${cond ? 'OK  ' : 'FALLO'} ${msg}`); };
/** espera a que algo salga (las hojas se montan un frame después del clic) */
const sale = (loc) => loc.first().waitFor({ state: 'visible', timeout: 4000 }).then(() => true).catch(() => false);

await (await import('node:fs/promises')).mkdir(CAP, { recursive: true });
const navegador = await chromium.launch();

/** mantener pulsado de verdad (eventos táctiles del navegador, no sintéticos) */
async function mantenerPulsado(page, cdp, loc, ms = 620, dx = 0, dy = 0) {
  const b = await loc.boundingBox();
  const x = b.x + b.width / 2, y = b.y + b.height / 2;
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y, id: 1 }] });
  if (dx || dy) {
    await page.waitForTimeout(80);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x + dx, y: y + dy, id: 1 }] });
  }
  await page.waitForTimeout(ms);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await page.waitForTimeout(150);
}

// ===================== MÓVIL 390 px =====================
{
  const ctx = await navegador.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 });
  await ctx.addInitScript((t) => { localStorage.setItem('jc.token', t); localStorage.setItem('jc.grupo', 'personal'); }, TOK);
  const page = await ctx.newPage();
  const cdp = await ctx.newCDPSession(page);
  page.on('pageerror', (e) => fallos.push('error de JS: ' + e.message));
  await page.goto(BASE + '/', { waitUntil: 'load' });
  await page.locator('.row').first().waitFor();
  const filas = page.locator('.row');
  comprobar(await filas.count() === 5, `móvil: se ven los 5 chats de prueba (${await filas.count()})`);
  await page.waitForTimeout(450); await page.screenshot({ path: `${CAP}/01-movil-lista.png` });

  // 1) desplazar no debe entrar en selección
  await mantenerPulsado(page, cdp, filas.first(), 620, 0, 40);
  comprobar(!(await page.locator('.cl-selbar').count()), 'móvil: arrastrar el dedo 40 px NO entra en selección');

  // 2) mantener pulsado entra en selección
  await mantenerPulsado(page, cdp, page.getByText('Prueba multisel 1'));
  comprobar(await page.locator('.cl-selbar').isVisible(), 'móvil: mantener pulsado entra en modo selección');
  comprobar((await page.locator('.selbar-n').textContent()) === '1 seleccionado', 'móvil: la barra pone «1 seleccionado»');
  await page.waitForTimeout(450); await page.screenshot({ path: `${CAP}/02-movil-1-seleccionado.png` });

  // 3) tocar otros dos los marca
  await page.getByText('Prueba multisel 2').tap();
  await page.getByText('Prueba multisel 3').tap();
  comprobar((await page.locator('.selbar-n').textContent()) === '3 seleccionados', 'móvil: tocando otros dos van 3 marcados');
  comprobar(await page.locator('.row.is-sel').count() === 3, 'móvil: 3 filas con fondo de selección y check');
  await page.waitForTimeout(450); await page.screenshot({ path: `${CAP}/03-movil-3-seleccionados.png` });

  // desmarcar y volver a marcar
  await page.getByText('Prueba multisel 3').tap();
  comprobar((await page.locator('.selbar-n').textContent()) === '2 seleccionados', 'móvil: volver a tocar desmarca');
  await page.getByText('Prueba multisel 3').tap();

  // 4) mover a Trabajo
  await page.getByLabel('Mover a un grupo').tap();
  await sale(page.getByRole('button', { name: 'Mover a Trabajo' }));
  await page.getByRole('button', { name: 'Mover a Trabajo' }).tap();
  await page.waitForTimeout(900);
  const trasMover = await estado();
  comprobar(trasMover.filter((c) => c.g === 'trabajo').length === 3, 'móvil: los 3 marcados están en Trabajo (API)');
  comprobar(!(await page.locator('.cl-selbar').count()), 'móvil: al actuar sale del modo selección');
  comprobar(await page.locator('.row').count() === 2, 'móvil: en Personal ya solo quedan 2');
  await page.waitForTimeout(450); await page.screenshot({ path: `${CAP}/04-movil-movidos-a-trabajo.png` });

  // 5) en Trabajo: seleccionar 3 y fijar
  await page.getByRole('tablist', { name: 'Filtrar por grupo' }).getByRole('tab', { name: 'Trabajo' }).tap();
  await page.waitForTimeout(300);
  await mantenerPulsado(page, cdp, page.getByText('Prueba multisel 1'));
  await page.getByText('Prueba multisel 2').tap();
  await page.getByText('Prueba multisel 3').tap();
  comprobar((await page.locator('.selbar-n').textContent()) === '3 seleccionados', 'móvil: en Trabajo vuelve a haber 3 marcados');
  await page.getByLabel('Fijar').tap();
  await page.waitForTimeout(900);
  const trasFijar = await estado();
  comprobar(trasFijar.filter((c) => c.p).length === 3, 'móvil: los 3 quedan fijados (API)');
  comprobar(await page.locator('.cl-group').first().textContent() === 'Fijadas', 'móvil: salen bajo «Fijadas»');
  await page.waitForTimeout(450); await page.screenshot({ path: `${CAP}/05-movil-fijados.png` });

  // 6) salir con la X
  await mantenerPulsado(page, cdp, page.getByText('Prueba multisel 1'));
  await page.getByLabel('Salir de la selección').tap();
  comprobar(!(await page.locator('.cl-selbar').count()), 'móvil: la X sale del modo selección');
  comprobar(await page.locator('.cl-name').isVisible(), 'móvil: vuelve la cabecera normal');

  // 7) «atrás» del móvil cierra la selección sin salir de la lista
  await mantenerPulsado(page, cdp, page.getByText('Prueba multisel 1'));
  await page.goBack();
  await page.waitForTimeout(400);
  comprobar(!(await page.locator('.cl-selbar').count()), 'móvil: «atrás» cierra la selección');
  comprobar(await page.locator('.row').count() === 3, 'móvil: «atrás» no sale de la lista');

  // 8) al vaciar la selección a mano también sale
  await mantenerPulsado(page, cdp, page.getByText('Prueba multisel 1'));
  await page.getByText('Prueba multisel 1').tap();
  comprobar(!(await page.locator('.cl-selbar').count()), 'móvil: al quedarse sin marcados sale del modo');

  // 9) un toque normal abre el chat (no se ha roto)
  await page.getByText('Prueba multisel 1').tap();
  await page.waitForTimeout(600);
  comprobar(page.url().includes('#/c/'), 'móvil: un toque normal sigue abriendo el chat');
  await page.goBack();
  await page.waitForTimeout(400);

  // 10) «atrás» de la APK (window.jcAtras: la pila de cosas abiertas de atras.ts)
  await mantenerPulsado(page, cdp, page.getByText('Prueba multisel 1'));
  await page.getByLabel('Más opciones').tap();
  await sale(page.getByRole('button', { name: /Seleccionar todos/ }));
  await page.evaluate('window.jcAtras()');
  await page.waitForTimeout(400);
  comprobar(await page.locator('.sheet-layer').count() === 0 && await page.locator('.cl-selbar').count() === 1,
    'móvil: el «atrás» de la APK cierra antes la hoja que la selección');
  const rAtras = await page.evaluate('window.jcAtras()');
  await page.waitForTimeout(300);
  comprobar(rAtras === true && !(await page.locator('.cl-selbar').count()), 'móvil: el siguiente «atrás» de la APK cierra la selección');

  // 11) archivar en lote
  await mantenerPulsado(page, cdp, page.getByText('Prueba multisel 2'));
  await page.getByLabel('Archivar').tap();
  await page.waitForTimeout(900);
  const arch = await api('GET', '/api/chats?archived=1');
  comprobar(arch.items.some((c) => c.title === 'Prueba multisel 2'), 'móvil: archivar en lote funciona (API)');
  comprobar(!(await page.getByText('Prueba multisel 2').count()), 'móvil: la archivada desaparece de la lista');
  await api('PATCH', `/api/chats/${arch.items.find((c) => c.title === 'Prueba multisel 2').id}`, { archived: false });
  await ctx.close();
}

// ===================== ESCRITORIO 1280 px =====================
{
  const ctx = await navegador.newContext({ viewport: { width: 1280, height: 860 } });
  await ctx.addInitScript((t) => { localStorage.setItem('jc.token', t); localStorage.setItem('jc.grupo', 'trabajo'); }, TOK);
  const page = await ctx.newPage();
  page.on('pageerror', (e) => fallos.push('error de JS: ' + e.message));
  await page.goto(BASE + '/', { waitUntil: 'load' });
  await page.locator('.row').first().waitFor();
  await page.waitForTimeout(400);

  // clic derecho entra en selección
  await page.getByText('Prueba multisel 1').click({ button: 'right' });
  comprobar(await page.locator('.cl-selbar').isVisible(), 'escritorio: clic derecho entra en modo selección');
  // ctrl+clic marca otro
  await page.getByText('Prueba multisel 2').click({ modifiers: ['Control'] });
  await page.getByText('Prueba multisel 3').click();
  comprobar((await page.locator('.selbar-n').textContent()) === '3 seleccionados', 'escritorio: Ctrl+clic y clic marcan hasta 3');
  await page.waitForTimeout(450); await page.screenshot({ path: `${CAP}/06-escritorio-3-seleccionados.png` });

  // quitar fijado en lote
  await page.getByLabel('Quitar fijado').click();
  await page.waitForTimeout(900);
  comprobar((await estado()).filter((c) => c.p).length === 0, 'escritorio: «Quitar fijado» en lote (API)');

  // Esc sale
  await page.getByText('Prueba multisel 1').click({ button: 'right' });
  await page.keyboard.press('Escape');
  comprobar(!(await page.locator('.cl-selbar').count()), 'escritorio: Esc sale del modo selección');

  // seleccionar todos desde ⋯ y mover a Personal
  await page.getByText('Prueba multisel 1').click({ button: 'right' });
  await page.getByLabel('Más opciones').click();
  await page.getByRole('button', { name: /Seleccionar todos/ }).click();
  await page.waitForTimeout(200);
  comprobar((await page.locator('.selbar-n').textContent()) === '3 seleccionados', 'escritorio: «Seleccionar todos» marca los 3 visibles');
  await page.waitForTimeout(450); await page.screenshot({ path: `${CAP}/07-escritorio-todos.png` });
  await page.getByLabel('Mover a un grupo').click();
  await page.getByRole('button', { name: 'Mover a Personal' }).click();
  await page.waitForTimeout(900);
  comprobar((await estado()).filter((c) => c.g === 'personal').length === 5, 'escritorio: los 5 están en Personal (API)');

  // ctrl+clic con uno marcado: ⋯ ofrece Renombrar
  await page.getByRole('tablist', { name: 'Filtrar por grupo' }).getByRole('tab', { name: 'Personal' }).click();
  await page.waitForTimeout(300);
  await page.getByText('Prueba multisel 4').click({ modifiers: ['Control'] });
  await page.getByLabel('Más opciones').click();
  comprobar(await sale(page.getByRole('button', { name: 'Renombrar' })), 'escritorio: con uno marcado el ⋯ ofrece el menú del chat (Renombrar)');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(300);

  // borrar en lote, con confirmación
  await page.getByText('Prueba multisel 1').click({ button: 'right' });
  await page.getByLabel('Más opciones').click();
  await page.getByRole('button', { name: /Seleccionar todos/ }).click();
  await page.waitForTimeout(200);
  await page.getByLabel('Eliminar').click();
  comprobar(await sale(page.getByText(/¿Eliminar 5 conversaciones\?/)), 'escritorio: Borrar pide confirmación');
  await page.waitForTimeout(450); await page.screenshot({ path: `${CAP}/08-escritorio-confirmar-borrado.png` });
  await page.getByRole('button', { name: 'Eliminar las 5' }).click();
  await page.waitForTimeout(1500);
  comprobar((await estado()).length === 0, 'escritorio: borrado en lote, no queda ninguna (API)');
  await page.waitForTimeout(450); await page.screenshot({ path: `${CAP}/09-escritorio-vacio.png` });
  await ctx.close();
}

await navegador.close();
console.log(`\n== ${ok.length} bien, ${fallos.length} mal`);
if (fallos.length) { console.log(fallos.join('\n')); process.exit(1); }
