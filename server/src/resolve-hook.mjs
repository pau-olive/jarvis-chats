import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export async function resolve(specifier, context, next) {
  try {
    return await next(specifier, context);
  } catch (err) {
    const rel = specifier.startsWith('./') || specifier.startsWith('../');
    if (!rel || !context.parentURL || err?.code !== 'ERR_MODULE_NOT_FOUND') throw err;
    for (const suf of ['.ts', '.mts', '.js', '/index.ts', '/index.js']) {
      const url = new URL(specifier + suf, context.parentURL);
      if (existsSync(fileURLToPath(url))) return next(url.href, context);
    }
    // `./x.js` escrito para TS compilado -> `./x.ts`
    if (specifier.endsWith('.js')) {
      const url = new URL(specifier.slice(0, -3) + '.ts', context.parentURL);
      if (existsSync(fileURLToPath(url))) return next(url.href, context);
    }
    throw err;
  }
}
