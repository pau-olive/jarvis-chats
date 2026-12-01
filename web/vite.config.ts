import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, relative, resolve, sep } from 'node:path';

// Identificador de esta build de la web (va dentro del JS y en dist/jc-web.json).
const BUILD = new Date().toISOString().replace(/\D/g, '').slice(2, 12) + '-' + Math.random().toString(36).slice(2, 6);
// API nativa mínima que necesita esta web (ver ActualizadorPlugin.API_NATIVA). Súbela solo si la web
// empieza a usar algo nativo nuevo: las APK más viejas dejarán de recibir esta web en caliente.
const API_NATIVA = 1;

/** Escribe dist/jc-web.json: build + lista de ficheros con sha256 (lo usan la APK y el aviso de la web). */
function manifiestoWeb(): Plugin {
  let outDir = 'dist';
  return {
    name: 'jc-web-manifiesto',
    apply: 'build',
    configResolved(c) { outDir = resolve(c.root, c.build.outDir); },
    closeBundle() {
      const files: { p: string; h: string; s: number }[] = [];
      const recorrer = (d: string) => {
        for (const n of readdirSync(d)) {
          const f = join(d, n);
          if (statSync(f).isDirectory()) { recorrer(f); continue; }
          const p = relative(outDir, f).split(sep).join('/');
          if (p === 'jc-web.json') continue;
          const datos = readFileSync(f);
          files.push({ p, h: createHash('sha256').update(datos).digest('hex'), s: datos.length });
        }
      };
      recorrer(outDir);
      files.sort((a, b) => a.p.localeCompare(b.p));
      writeFileSync(join(outDir, 'jc-web.json'), JSON.stringify({ build: BUILD, api: API_NATIVA, files }));
    },
  };
}

/** Copia a dist/ lo que pdf.js carga aparte: las fuentes base (Helvetica, Times…) y los .wasm de las
 *  imágenes raras (JBIG2/JPEG2000 de los PDF escaneados). Van EMPAQUETADOS, nunca de una CDN.
 *  En desarrollo se sirven con un middleware desde las mismas rutas. */
function extrasPdf(): Plugin {
  const req = createRequire(import.meta.url);
  const raiz = dirname(req.resolve('pdfjs-dist/package.json'));
  const partes = [
    { ruta: 'pdf-fonts', dir: join(raiz, 'standard_fonts'), filtro: /\.(pfb|ttf)$/, tipo: 'application/octet-stream' },
    { ruta: 'pdf-wasm', dir: join(raiz, 'wasm'), filtro: /^(?!quickjs).*\.wasm$/, tipo: 'application/wasm' },
  ];
  return {
    name: 'jc-pdf-extras',
    configureServer(s) {
      for (const p of partes) {
        s.middlewares.use(`/${p.ruta}`, (req2, res, next) => {
          const n = (req2.url || '').replace(/^\//, '').split('?')[0];
          if (!p.filtro.test(n) || !readdirSync(p.dir).includes(n)) return next();
          res.setHeader('Content-Type', p.tipo);
          res.end(readFileSync(join(p.dir, n)));
        });
      }
    },
    generateBundle() {
      for (const p of partes) {
        for (const n of readdirSync(p.dir).filter((f) => p.filtro.test(f))) {
          this.emitFile({ type: 'asset', fileName: `${p.ruta}/${n}`, source: readFileSync(join(p.dir, n)) });
        }
      }
    },
  };
}

export default defineConfig({
  base: './',
  plugins: [react(), extrasPdf(), manifiestoWeb()],
  define: { __JC_BUILD__: JSON.stringify(BUILD) },
  server: { fs: { allow: ['..'] } },
  build: { outDir: 'dist', emptyOutDir: true, target: 'es2020', chunkSizeWarningLimit: 900 },
});
