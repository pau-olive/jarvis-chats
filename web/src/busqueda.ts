// Utilidades del buscador: palabras, resaltado sin tildes y «salto» al mensaje encontrado.

/** minúsculas y sin tildes (igual que el servidor) */
export function normalizar(s: string): string {
  return s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
}

/** Palabras de la búsqueda (las de 1 letra solo si no hay otras). */
export function palabras(q: string): string[] {
  const ws = normalizar(q).split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  const largas = ws.filter((w) => w.length >= 2);
  return [...new Set(largas.length ? largas : ws)].slice(0, 8);
}

/** Rangos [ini, fin) del texto ORIGINAL donde aparece alguna palabra (sin importar tildes ni mayúsculas). */
export function rangos(texto: string, ws: string[]): [number, number][] {
  if (!ws.length || !texto) return [];
  let n = normalizar(texto);
  let mapa: number[] | null = null; // null = correspondencia 1:1 (lo normal)
  if (n.length !== texto.length) {
    n = '';
    mapa = [];
    for (let i = 0; i < texto.length; i++) {
      const c = normalizar(texto[i]);
      for (let k = 0; k < c.length; k++) { n += c[k]; mapa.push(i); }
    }
    mapa.push(texto.length);
  }
  const at = (i: number) => (mapa ? mapa[i] : i);
  const out: [number, number][] = [];
  for (const w of ws) {
    let p = n.indexOf(w);
    while (p >= 0) {
      out.push([at(p), at(p + w.length - 1) + 1]);
      p = n.indexOf(w, p + w.length);
    }
  }
  out.sort((a, b) => a[0] - b[0]);
  const fus: [number, number][] = [];
  for (const r of out) {
    const u = fus[fus.length - 1];
    if (u && r[0] <= u[1]) u[1] = Math.max(u[1], r[1]); else fus.push([r[0], r[1]]);
  }
  return fus;
}

export type Trozo = { t: string; hl: boolean };

/** Trozos de un texto con las palabras marcadas. */
export function marcar(texto: string, ws: string[]): Trozo[] {
  const rs = rangos(texto, ws);
  const out: Trozo[] = [];
  let i = 0;
  for (const [a, b] of rs) {
    if (a > i) out.push({ t: texto.slice(i, a), hl: false });
    out.push({ t: texto.slice(a, b), hl: true });
    i = b;
  }
  if (i < texto.length) out.push({ t: texto.slice(i), hl: false });
  return out;
}

/** Trozos de un fragmento del servidor (coincidencias entre \u0002 y \u0003). */
export function trozosFragmento(s: string): Trozo[] {
  const out: Trozo[] = [];
  const re = /\u0002([^\u0003]*)\u0003/g;
  let i = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(s))) {
    if (m.index > i) out.push({ t: s.slice(i, m.index), hl: false });
    out.push({ t: m[1], hl: true });
    i = m.index + m[0].length;
  }
  if (i < s.length) out.push({ t: s.slice(i), hl: false });
  // limpieza ligera de markdown para que se lea como texto
  return out.map((x) => ({ ...x, t: x.t.replace(/[*`#>]+/g, '').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1') }));
}

/** Fragmento con marcas a partir de un texto completo (para el modo demo). */
export function fragmento(texto: string, ws: string[], ancho = 70): string | undefined {
  const t = texto.replace(/\s+/g, ' ').trim();
  const rs = rangos(t, ws);
  if (!rs.length) return undefined;
  const ini = Math.max(0, rs[0][0] - ancho);
  const fin = Math.min(t.length, rs[0][1] + ancho * 1.6);
  let s = '';
  let i = ini;
  for (const [a, b] of rs) {
    if (b <= ini || a >= fin) continue;
    s += t.slice(i, Math.max(i, a)) + '\u0002' + t.slice(Math.max(i, a), b) + '\u0003';
    i = b;
  }
  s += t.slice(i, fin);
  return (ini > 0 ? '…' : '') + s + (fin < t.length ? '…' : '');
}

// ---------- salto al mensaje al abrir un resultado ----------
export interface Salto { chatId: string; messageId?: string; q: string }
let pendiente: (Salto & { t: number }) | null = null;
export const salto = {
  poner(s: Salto) { pendiente = { ...s, t: Date.now() }; },
  /** lo consulta el chat al abrirse; se borra con limpiar() al terminar el salto */
  tomar(chatId: string): Salto | null {
    if (!pendiente || pendiente.chatId !== chatId || Date.now() - pendiente.t > 20_000) return null;
    return pendiente;
  },
  limpiar() { pendiente = null; },
};
