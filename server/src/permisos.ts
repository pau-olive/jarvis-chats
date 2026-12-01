// Modo de permisos de las IA (una sola variable para todas).
//   JC_PERMISOS=nunca      (por defecto) ninguna IA pide permiso: Claude en bypassPermissions, Codex con
//                          approvalPolicy 'never' + sandbox 'danger-full-access', OpenCode/Jarvis auto-aprueban.
//                          Las PREGUNTAS de verdad (AskUserQuestion, requestUserInput) siguen llegando.
//   JC_PERMISOS=preguntar  comportamiento anterior: tarjetas Permitir / Permitir siempre / Denegar.
export const PERMISOS: 'nunca' | 'preguntar' =
  (process.env.JC_PERMISOS || 'nunca').trim().toLowerCase() === 'preguntar' ? 'preguntar' : 'nunca';

/** true = no se pregunta ningún permiso (modo «dangerous»). */
export const SIN_PERMISOS = PERMISOS === 'nunca';
