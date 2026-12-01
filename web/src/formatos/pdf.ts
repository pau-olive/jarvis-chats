/** PDF con pdf.js EMPAQUETADO en la web (nada de CDN): en el WebView de Android el PDF incrustado
 *  no funciona, así que cada página se pinta en un <canvas>. Se carga aparte (import dinámico): son
 *  ~1,8 MB que solo se bajan la primera vez que Pau abre un PDF. */
type Pdfjs = typeof import('pdfjs-dist');
export type PdfDoc = Awaited<ReturnType<Pdfjs['getDocument']>['promise']>;

let lib: Promise<Pdfjs> | null = null;

function cargar(): Promise<Pdfjs> {
  lib ??= (async () => {
    const [mod, worker] = await Promise.all([
      import('pdfjs-dist/legacy/build/pdf.mjs') as Promise<Pdfjs>,
      import('pdfjs-dist/legacy/build/pdf.worker.min.mjs?url'),
    ]);
    mod.GlobalWorkerOptions.workerSrc = worker.default;
    return mod;
  })().catch((e) => { lib = null; throw e; });
  return lib;
}

/** Las fuentes base (Helvetica, Times…) y los .wasm los copia vite a dist/ desde pdfjs-dist (ver vite.config.ts). */
const junto = (carpeta: string) => new URL(carpeta, document.baseURI).href;

export async function abrirPdf(datos: ArrayBuffer): Promise<PdfDoc> {
  const pdfjs = await cargar();
  // 19/11/2026: pdf.js TRANSFIERE el buffer al worker y lo deja «detached». Si la vista se monta otra
  // vez con el mismo ArrayBuffer (reabrir, StrictMode…) fallaba con «ArrayBuffer … is already detached».
  // Se le pasa siempre una copia y el original queda intacto.
  return pdfjs.getDocument({ data: new Uint8Array(datos.slice(0)), standardFontDataUrl: junto('pdf-fonts/'), wasmUrl: junto('pdf-wasm/') }).promise;
}
