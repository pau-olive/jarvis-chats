/** Pinta un título con `código` en línea (los títulos de herramientas y permisos lo usan). */
export function Inline({ text }: { text: string }) {
  const trozos = text.split(/(`[^`]+`)/g);
  return (
    <>
      {trozos.map((t, i) => (t.startsWith('`') && t.endsWith('`') && t.length > 2 ? <code key={i} className="ic">{t.slice(1, -1)}</code> : <span key={i}>{t}</span>))}
    </>
  );
}
