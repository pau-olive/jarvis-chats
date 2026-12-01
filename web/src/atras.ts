/**
 * El botón «atrás» del móvil (y el del navegador), en un único sitio.
 *
 * Todo lo que se abre encima —el visor, las hojas (Sheet), los menús, el selector de modelo, los
 * subagentes, las shells, Ajustes…— se apunta aquí mientras está abierto con `useCapa(abierta, cerrar)`.
 * «Atrás» cierra siempre la última que se abrió; cuando no queda ninguna, la pantalla registrada con
 * `registrarPantalla` vuelve a la lista de chats; y si ya estamos en la lista, `atras()` devuelve false
 * y la APK manda la app a segundo plano (MainActivity → moveTaskToBack), nunca la cierra.
 *
 * En la APK quien llama es MainActivity (OnBackPressedCallback, también con el gesto de Android 13+)
 * a través de `window.jcAtras()`: así el comportamiento vive en la web, que se actualiza sola.
 * En el navegador el mismo gesto es el botón «atrás»: mientras hay algo abierto se mantiene una entrada
 * «centinela» en el historial para tener qué retroceder, y se quita al cerrarlo todo.
 */
import { useEffect, useRef } from 'react';

type Capa = { cerrar: () => void; fuera: boolean };

const pila: Capa[] = [];
let ignorarPop = false;
let quitarPendiente = false;

const hayCentinela = () => !!(history.state as { jcCapa?: boolean } | null)?.jcCapa;

function ponerCentinela() {
  if (hayCentinela()) return;
  history.pushState({ ...((history.state as object | null) ?? {}), jcCapa: true }, '', location.href);
}

/** Se aplaza un tick: pasar de una hoja a otra (menú → «Renombrar») no debe tocar el historial. */
function quitarCentinela() {
  if (quitarPendiente) return;
  quitarPendiente = true;
  setTimeout(() => {
    quitarPendiente = false;
    if (pila.length || !hayCentinela()) return;
    ignorarPop = true;
    setTimeout(() => { ignorarPop = false; }, 500);   // por si ese back no llegara a dar popstate
    history.back();
  }, 0);
}

/** Apunta una capa abierta. Devuelve la función para darla de baja (la del `useEffect`). */
export function abrirCapa(cerrar: () => void): () => void {
  const c: Capa = { cerrar, fuera: false };
  pila.push(c);
  ponerCentinela();
  return () => {
    if (c.fuera) return;                 // ya la cerró «atrás»
    const i = pila.indexOf(c);
    if (i >= 0) pila.splice(i, 1);
    if (!pila.length) quitarCentinela();
  };
}

/** Mientras `abierta`, «atrás» cierra esto antes que nada de lo que haya debajo. */
export function useCapa(abierta: boolean, cerrar: () => void) {
  const ref = useRef(cerrar);
  ref.current = cerrar;
  useEffect(() => { if (abierta) return abrirCapa(() => ref.current()); }, [abierta]);
}

function cerrarArriba(desdePop: boolean): boolean {
  const c = pila.pop();
  if (!c) return false;
  c.fuera = true;
  if (pila.length) { if (desdePop) ponerCentinela(); }   // quedan capas: hace falta otro centinela
  else if (!desdePop) quitarCentinela();
  c.cerrar();
  return true;
}

/** Al cambiar de pantalla no se queda nada flotando encima (el historial ya lo lleva la ruta). */
function cerrarTodas() {
  const todas = pila.splice(0, pila.length).reverse();
  for (const c of todas) c.fuera = true;
  for (const c of todas) c.cerrar();
}

let pantalla: (() => boolean) | null = null;

/** La pantalla de debajo (App): devuelve true si «atrás» la ha hecho volver a la lista. */
export function registrarPantalla(f: () => boolean) {
  pantalla = f;
  return () => { if (pantalla === f) pantalla = null; };
}

/** Qué hace «atrás». false = no queda nada: la APK manda la app a segundo plano. */
export function atras(desdePop = false): boolean {
  if (cerrarArriba(desdePop)) return true;
  if (desdePop) return true;                      // el navegador ya ha navegado él solo
  return pantalla ? pantalla() : false;
}

/** ¿Hay algo abierto encima? (para las pruebas y para quien quiera saberlo) */
export const hayCapas = () => pila.length;

window.addEventListener('popstate', () => {
  if (ignorarPop) { ignorarPop = false; return; }
  atras(true);
});
window.addEventListener('hashchange', cerrarTodas);

// La APK (MainActivity) llama aquí en cada «atrás»; si devuelve false, moveTaskToBack.
(window as unknown as { jcAtras?: () => boolean }).jcAtras = () => atras(false);
