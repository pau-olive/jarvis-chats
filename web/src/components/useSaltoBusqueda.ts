// Al abrir un resultado del buscador: carga hacia atrás hasta el mensaje encontrado, lo centra,
// lo hace destellar y resalta las palabras buscadas en la conversación (CSS Custom Highlight API).
import { useEffect, useRef, type MutableRefObject, type RefObject } from 'react';
import { api } from '../api';
import { normalizar, palabras, rangos, salto, type Salto } from '../busqueda';
import { useStore } from '../store';

const NOMBRE = 'jc-busqueda';

/** Resalta las palabras en el árbol (si el navegador lo admite) y devuelve los rangos encontrados. */
function resaltar(root: HTMLElement | null, ws: string[]): Range[] {
  const rs: Range[] = [];
  if (!root || !ws.length) return rs;
  const tw = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let n = tw.nextNode(); n && rs.length < 1500; n = tw.nextNode()) {
    const t = n.nodeValue || '';
    if (t.length < 2) continue;
    for (const [a, b] of rangos(t, ws)) {
      const r = document.createRange();
      r.setStart(n, a); r.setEnd(n, b);
      rs.push(r);
    }
  }
  const reg = (globalThis.CSS as unknown as { highlights?: Map<string, unknown> } | undefined)?.highlights;
  const H = (globalThis as unknown as { Highlight?: new (...r: Range[]) => unknown }).Highlight;
  if (reg && H) reg.set(NOMBRE, new H(...rs));
  return rs;
}

function quitarResaltado() {
  (globalThis.CSS as unknown as { highlights?: Map<string, unknown> } | undefined)?.highlights?.delete(NOMBRE);
}

export function useSaltoBusqueda(chatId: string, scroller: RefObject<HTMLDivElement | null>, pegado: MutableRefObject<boolean>) {
  const ms = useStore((s) => s.messages[chatId]);
  const obj = useRef<Salto | null | undefined>(undefined);
  if (obj.current === undefined) obj.current = salto.tomar(chatId);
  const fase = useRef<'buscar' | 'hecho'>(obj.current ? 'buscar' : 'hecho');
  const cargando = useRef(false);
  const vueltas = useRef(0);
  const ws = useRef(obj.current ? palabras(obj.current.q) : []);

  useEffect(() => {
    const o = obj.current;
    if (!o) return;
    if (fase.current === 'hecho') {
      // la conversación cambia (streaming, más mensajes): mantener las palabras resaltadas
      const t = setTimeout(() => resaltar(scroller.current, ws.current), 120);
      return () => clearTimeout(t);
    }
    if (o.messageId) pegado.current = false;
    if (!ms?.loaded) return;
    const id = o.messageId;
    const esta = !!id && ms.items.some((m) => m.id === id);
    if (id && !esta && ms.hasMore && vueltas.current < 25 && ms.items.length) {
      if (cargando.current) return;
      cargando.current = true;
      vueltas.current++;
      api.messages(chatId, { before: ms.items[0].id, limit: 200 }).then(
        (r) => { cargando.current = false; useStore.getState().setMessages(chatId, r.items, r.hasMore, 'prepend'); },
        () => { cargando.current = false; fase.current = 'hecho'; },
      );
      return;
    }
    let t2: ReturnType<typeof setTimeout> | undefined;
    const raf = requestAnimationFrame(() => {
      fase.current = 'hecho';
      salto.limpiar();
      const root = scroller.current;
      const rs = resaltar(root, ws.current);
      if (!id || !esta || !root) { pegado.current = true; return; }
      const el = root.querySelector<HTMLElement>(`[data-mid="${CSS.escape(id)}"]`);
      if (!el) return;
      // centrar la primera coincidencia dentro del mensaje (los del asistente pueden ser muy largos)
      const ir = () => {
        const larga = [...ws.current].sort((x, y) => y.length - x.length)[0] ?? '';
        const dentro = rs.filter((x) => el.contains(x.startContainer));
        const r = dentro.find((x) => normalizar(x.toString()).includes(larga)) ?? dentro[0];
        const caja = r?.getBoundingClientRect();
        if (caja && caja.height) {
          const sc = root.getBoundingClientRect();
          root.scrollTop += caja.top - sc.top - root.clientHeight * 0.4;
        } else el.scrollIntoView({ block: el.offsetHeight > root.clientHeight ? 'start' : 'center' });
      };
      ir();
      t2 = setTimeout(ir, 250); // por si el markdown/imágenes cambian la altura
      el.classList.remove('is-hit');
      void el.offsetWidth;
      el.classList.add('is-hit');
    });
    return () => { cancelAnimationFrame(raf); clearTimeout(t2); };
  }, [ms, chatId, scroller, pegado]);

  useEffect(() => () => quitarResaltado(), []);
}
