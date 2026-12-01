/** Qué se puede previsualizar dentro del chat (sin descargarlo) y cómo. */
export type Vista = 'imagen' | 'svg' | 'pdf' | 'hoja' | 'csv' | 'docx' | 'texto' | 'video' | 'audio' | 'html' | 'zip' | 'no';

export const extensionDe = (name: string) => (/\.([A-Za-z0-9]+)$/.exec(name)?.[1] ?? '').toLowerCase();

/** Extensiones de texto/código que se enseñan con resaltado (la lista de Markdown.tsx manda para el idioma). */
const TEXTO = new Set([
  'txt', 'md', 'markdown', 'json', 'jsonl', 'ndjson', 'csv', 'tsv', 'log', 'ini', 'cfg', 'conf', 'toml', 'yaml', 'yml', 'env', 'properties',
  'ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'py', 'rb', 'php', 'go', 'rs', 'java', 'kt', 'kts', 'swift', 'c', 'h', 'cpp', 'hpp', 'cc', 'cs',
  'sh', 'bash', 'zsh', 'fish', 'ps1', 'bat', 'sql', 'css', 'scss', 'less', 'xml', 'svg', 'patch', 'diff', 'dockerfile', 'gradle', 'lua', 'r', 'm',
  'tex', 'srt', 'vtt', 'gitignore', 'editorconfig', 'ipynb',
]);
const HOJA = new Set(['xlsx', 'xlsm', 'ods']);
const VIDEO = new Set(['mp4', 'webm', 'ogv', 'mov', 'm4v']);
const AUDIO = new Set(['mp3', 'wav', 'ogg', 'oga', 'm4a', 'aac', 'flac', 'opus']);
const IMAGEN = new Set(['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'avif']);

/** Tamaño máximo que se trae el navegador para previsualizar, por tipo (más allá, se descarga). */
export const TOPE: Partial<Record<Vista, number>> = {
  pdf: 80 * 1024 * 1024, hoja: 25 * 1024 * 1024, docx: 40 * 1024 * 1024, csv: 12 * 1024 * 1024,
  texto: 8 * 1024 * 1024, html: 4 * 1024 * 1024, svg: 4 * 1024 * 1024,
};

export function vistaDe(name: string, mime?: string): Vista {
  const ext = extensionDe(name);
  const m = (mime || '').toLowerCase();
  if (ext === 'heic' || ext === 'heif' || ext === 'mkv' || ext === 'avi') return 'no';   // el navegador no los sabe pintar
  if (ext === 'svg' || m === 'image/svg+xml') return 'svg';
  if (IMAGEN.has(ext) || /^image\//.test(m)) return 'imagen';
  if (ext === 'pdf' || m === 'application/pdf') return 'pdf';
  if (ext === 'zip' || m === 'application/zip' || m === 'application/x-zip-compressed') return 'zip';
  if (HOJA.has(ext)) return 'hoja';
  if (ext === 'csv' || ext === 'tsv') return 'csv';
  if (ext === 'docx') return 'docx';
  if (ext === 'html' || ext === 'htm') return 'html';
  if (VIDEO.has(ext) || /^video\//.test(m)) return 'video';
  if (AUDIO.has(ext) || /^audio\//.test(m)) return 'audio';
  if (TEXTO.has(ext) || /^text\//.test(m) || m === 'application/json') return 'texto';
  if (!ext && /^text\//.test(m)) return 'texto';
  return 'no';
}

/** ¿se puede abrir en el visor? (si no, el chip sigue siendo una descarga normal) */
export function sePuedeVer(name: string, mime?: string, size?: number): boolean {
  const v = vistaDe(name, mime);
  if (v === 'no') return false;
  const tope = TOPE[v];
  return !(tope && size != null && size > tope);
}

/** Motivo por el que un formato no se puede previsualizar, para decírselo a Pau. */
export const PORQUE_NO: Record<string, string> = {
  doc: 'Word antiguo (.doc): el formato binario no se puede leer en el navegador.',
  xls: 'Excel antiguo (.xls): el formato binario no se puede leer en el navegador.',
  ppt: 'PowerPoint antiguo (.ppt): el formato binario no se puede leer en el navegador.',
  pptx: 'PowerPoint (.pptx): todavía no tiene vista previa.',
  odt: 'OpenDocument de texto (.odt): todavía no tiene vista previa.',
  odp: 'Presentación OpenDocument (.odp): todavía no tiene vista previa.',
  rtf: 'RTF: todavía no tiene vista previa.',
  gz: 'Archivo comprimido (gz): de momento solo se pueden ver por dentro los .zip.',
  tar: 'Archivo comprimido (tar): de momento solo se pueden ver por dentro los .zip.',
  '7z': 'Archivo comprimido (7z): de momento solo se pueden ver por dentro los .zip.',
  rar: 'Archivo comprimido (rar): de momento solo se pueden ver por dentro los .zip.',
  apk: 'Instalador de Android: solo descarga.',
  heic: 'Imagen HEIC: el navegador no la sabe pintar.',
  mkv: 'Vídeo MKV: el navegador no lo sabe reproducir.',
  avi: 'Vídeo AVI: el navegador no lo sabe reproducir.',
  heif: 'Imagen HEIF: el navegador no la sabe pintar.',
};
