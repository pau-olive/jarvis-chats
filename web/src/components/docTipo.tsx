/** Etiqueta de color con el tipo de archivo (PDF, IPYNB, XLSX…), compartida por las tarjetas de los
 *  mensajes y por la lista de «Archivos» del panel lateral. */
import { IcFile } from './Icons';

export const TIPOS: Record<string, string> = {
  pdf: 'pdf', doc: 'doc', docx: 'doc', odt: 'doc', rtf: 'doc',
  xls: 'hoja', xlsx: 'hoja', csv: 'hoja', ods: 'hoja',
  ppt: 'pres', pptx: 'pres', odp: 'pres', key: 'pres',
  zip: 'zip', rar: 'zip', '7z': 'zip', gz: 'zip', tar: 'zip', tgz: 'zip',
  png: 'img', jpg: 'img', jpeg: 'img', gif: 'img', webp: 'img', svg: 'img', heic: 'img',
  mp4: 'av', mov: 'av', webm: 'av', mkv: 'av', mp3: 'av', wav: 'av', m4a: 'av', ogg: 'av',
  ipynb: 'cod', py: 'cod', js: 'cod', ts: 'cod', tsx: 'cod', json: 'cod', html: 'cod', css: 'cod', sh: 'cod', sql: 'cod', tex: 'cod',
  txt: 'txt', md: 'txt', log: 'txt',
};
export function extension(name: string): string {
  const m = /\.([a-z0-9]{1,6})$/i.exec(name);
  return m ? m[1].toLowerCase() : '';
}


export function DocBadge({ name, peque }: { name: string; peque?: boolean }) {
  const ext = extension(name);
  return (
    <span className={`doc-card-tipo doc-tipo--${TIPOS[ext] ?? 'otro'}${peque ? ' is-peque' : ''}`} aria-hidden>
      {ext ? <span className="doc-card-ext">{ext.length > 5 ? ext.slice(0, 5) : ext}</span> : <IcFile size={peque ? 14 : 18} />}
    </span>
  );
}
