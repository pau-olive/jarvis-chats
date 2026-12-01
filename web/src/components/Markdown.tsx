import { memo, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import hljs from 'highlight.js/lib/core';
import typescript from 'highlight.js/lib/languages/typescript';
import javascript from 'highlight.js/lib/languages/javascript';
import python from 'highlight.js/lib/languages/python';
import bash from 'highlight.js/lib/languages/bash';
import shell from 'highlight.js/lib/languages/shell';
import json from 'highlight.js/lib/languages/json';
import ini from 'highlight.js/lib/languages/ini';
import yaml from 'highlight.js/lib/languages/yaml';
import css from 'highlight.js/lib/languages/css';
import xml from 'highlight.js/lib/languages/xml';
import sql from 'highlight.js/lib/languages/sql';
import diff from 'highlight.js/lib/languages/diff';
import go from 'highlight.js/lib/languages/go';
import rust from 'highlight.js/lib/languages/rust';
import java from 'highlight.js/lib/languages/java';
import kotlin from 'highlight.js/lib/languages/kotlin';
import markdown from 'highlight.js/lib/languages/markdown';
import dockerfile from 'highlight.js/lib/languages/dockerfile';
import nginx from 'highlight.js/lib/languages/nginx';
import { IcCheck, IcCopy } from './Icons';
import { copiar, urlAdjunto } from '../util';
import { abrirVisor, BotonAmpliar } from './visorApi';

const L: Record<string, Parameters<typeof hljs.registerLanguage>[1]> = {
  typescript, javascript, python, bash, shell, json, ini, yaml, css, xml, sql, diff, go, rust, java, kotlin, markdown, dockerfile, nginx,
};
for (const [k, v] of Object.entries(L)) hljs.registerLanguage(k, v);
const ALIAS: Record<string, string> = {
  ts: 'typescript', tsx: 'typescript', js: 'javascript', jsx: 'javascript', mjs: 'javascript', py: 'python', sh: 'bash', zsh: 'bash',
  console: 'shell', toml: 'ini', conf: 'ini', systemd: 'ini', yml: 'yaml', html: 'xml', svg: 'xml', md: 'markdown', docker: 'dockerfile', kt: 'kotlin', rs: 'rust', patch: 'diff',
};
const NOMBRE: Record<string, string> = { typescript: 'TypeScript', javascript: 'JavaScript', python: 'Python', bash: 'Bash', shell: 'Terminal', json: 'JSON', ini: 'INI', yaml: 'YAML', css: 'CSS', xml: 'HTML', sql: 'SQL', diff: 'Diff', go: 'Go', rust: 'Rust', java: 'Java', kotlin: 'Kotlin', markdown: 'Markdown', dockerfile: 'Dockerfile', nginx: 'Nginx' };

export function CopyButton({ text, label = true, className = '' }: { text: string; label?: boolean; className?: string }) {
  const [ok, setOk] = useState(false);
  return (
    <button
      type="button"
      className={`copy-btn ${ok ? 'is-ok' : ''} ${className}`}
      onClick={async () => { if (await copiar(text)) { setOk(true); setTimeout(() => setOk(false), 1600); } }}
      aria-label="Copiar"
    >
      {ok ? <IcCheck size={15} /> : <IcCopy size={15} />}
      {label && <span>{ok ? 'Copiado' : 'Copiar'}</span>}
    </button>
  );
}

/** Un bloque de código es «largo» cuando no se ve entero de un vistazo: ahí sale el botón «Ampliar». */
const esLargo = (code: string) => code.length > 1200 || code.split('\n').length > 18;

export function CodeBlock({ code, lang, nombre, ampliable = true }: { code: string; lang?: string; nombre?: string; ampliable?: boolean }) {
  const id = lang ? ALIAS[lang.toLowerCase()] ?? lang.toLowerCase() : undefined;
  const html = useMemo(() => {
    try {
      if (id && hljs.getLanguage(id)) return hljs.highlight(code, { language: id, ignoreIllegals: true }).value;
    } catch { /* */ }
    return null;
  }, [code, id]);
  const titulo = nombre || (id && NOMBRE[id]) || lang || 'Código';
  return (
    <div className="codeblock">
      <div className="codeblock-head">
        <span>{titulo}</span>
        <span className="codeblock-acciones">
          {ampliable && esLargo(code) && <BotonAmpliar onClick={() => abrirVisor({ k: 'codigo', name: titulo, code, lang })} titulo="Ver el código a pantalla completa" />}
          <CopyButton text={code} />
        </span>
      </div>
      <pre>{html != null ? <code className="hljs" dangerouslySetInnerHTML={{ __html: html }} /> : <code className="hljs">{code}</code>}</pre>
    </div>
  );
}

/** Tabla del markdown: si no cabe a lo ancho, se puede ver a pantalla completa. */
function TablaMd({ children }: { children: ReactNode }) {
  const caja = useRef<HTMLDivElement>(null);
  const [ancha, setAncha] = useState(false);
  useEffect(() => {
    const el = caja.current;
    if (!el) return;
    const mirar = () => setAncha(el.scrollWidth - el.clientWidth > 8);
    mirar();
    const ro = new ResizeObserver(mirar);
    ro.observe(el);
    return () => ro.disconnect();
  }, [children]);
  return (
    <div className="table-caja">
      <div className="table-wrap" ref={caja}><table>{children}</table></div>
      {ancha && (
        <div className="table-pie">
          <BotonAmpliar onClick={() => abrirVisor({ k: 'nodo', name: 'Tabla', nodo: <div className="prev-tabla"><table>{children}</table></div> })} titulo="Ver la tabla a pantalla completa" />
        </div>
      )}
    </div>
  );
}

function textoDe(n: ReactNode): string {
  if (typeof n === 'string' || typeof n === 'number') return String(n);
  if (Array.isArray(n)) return n.map(textoDe).join('');
  if (n && typeof n === 'object' && 'props' in n) return textoDe((n as { props: { children?: ReactNode } }).props.children);
  return '';
}

const components: Components = {
  pre: ({ children }) => <>{children}</>,
  code: ({ className, children }) => {
    const m = /language-([\w+-]+)/.exec(className ?? '');
    const txt = textoDe(children);
    if (m || txt.includes('\n')) return <CodeBlock code={txt.replace(/\n$/, '')} lang={m?.[1]} />;
    return <code className="ic">{children}</code>;
  },
  a: ({ href, children }) => <a href={href} target="_blank" rel="noreferrer noopener">{children}</a>,
  table: ({ children }) => <TablaMd>{children}</TablaMd>,
  img: ({ src, alt, title }) => {
    const url = typeof src === 'string' ? (src.startsWith('/api/') ? urlAdjunto(src) : src) : '';
    if (!url) return null;
    return <img className="md-img" src={url} alt={alt ?? ''} title={title} loading="lazy" data-visor="" onClick={() => abrirVisor({ k: 'img', url, name: alt || title || 'Imagen' })} />;
  },
};

export const Markdown = memo(function Markdown({ text }: { text: string }) {
  return (
    <div className="md">
      <ReactMarkdown remarkPlugins={[remarkGfm]} components={components}>{text}</ReactMarkdown>
    </div>
  );
});
