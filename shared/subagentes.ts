// Escribir a un subagente de Claude desde la app.
// Claude Code no deja mandar un mensaje a un subagente sin pasar por el agente principal en modo -p (el envío
// directo `submitToAgent` solo existe en la terminal interactiva), así que la app manda al chat principal un
// mensaje de usuario con esta forma fija; el modelo se lo pasa tal cual con SendMessage({to: agentId}).
// La app lo reconoce (leerMensajeASubagente) y lo pinta como «→ Subagente X: texto», no la instrucción cruda.

// (delante puede ir la etiqueta «[Le hablo desde: …]» que el servidor añade al texto que recibe la IA)
const CABECERA = /^\s*(?:\[Le hablo desde:[^\]\n]*\]\s*)?\[Para el subagente «([^»\n]*)» \(([A-Za-z0-9_-]+)\)\]: /;
const PIE = '\n\n(Pau escribe a ese subagente desde la app: pásale el texto anterior TAL CUAL con SendMessage';

export function mensajeASubagente(descripcion: string, agentId: string, texto: string): string {
  const d = descripcion.replace(/[«»\n]/g, ' ').trim() || 'subagente';
  return `[Para el subagente «${d}» (${agentId})]: ${texto.trim()}` +
    `${PIE} (to: "${agentId}") y no hagas nada más en este turno. Cuando conteste, dime en una frase qué ha dicho.)`;
}

/** Si `text` es un mensaje para un subagente, sus piezas; si no, null */
export function leerMensajeASubagente(text: string): { descripcion: string; agentId: string; texto: string } | null {
  const m = CABECERA.exec(text);
  if (!m) return null;
  const resto = text.slice(m[0].length);
  const i = resto.lastIndexOf(PIE);
  return { descripcion: m[1], agentId: m[2], texto: (i >= 0 ? resto.slice(0, i) : resto).trim() };
}
