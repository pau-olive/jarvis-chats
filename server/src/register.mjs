// Registra el hook de resolución: permite imports relativos sin extensión
// (`./algo` -> `./algo.ts` / `./algo/index.ts`), útil para los adaptadores.
import { register } from 'node:module';
register('./resolve-hook.mjs', import.meta.url);
