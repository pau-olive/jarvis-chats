import { useState } from 'react';
import { api, auth } from '../api';
import { MOCK } from '../config';
import { IcLock, Mark } from './Icons';

export function Login({ onOk, control = false }: { onOk: () => void; control?: boolean }) {
  const [pw, setPw] = useState('');
  const [err, setErr] = useState('');
  const [cargando, setCargando] = useState(false);
  const entrar = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pw) return;
    setCargando(true); setErr('');
    try {
      const t = await api.login(pw);
      auth.set(t);
      onOk();
    } catch (e) {
      const m = (e as Error).message;
      setErr(/401|403/.test(m) ? 'Contraseña incorrecta' : m || 'No se pudo entrar');
      setCargando(false);
    }
  };
  return (
    <div className="login">
      <form className="login-card" onSubmit={entrar}>
        <Mark size={54} className="hero-mark" />
        <h1 className="login-t">{control ? 'Jarvis Control' : 'Jarvis'}</h1>
        <p className="login-s">{control ? 'Entra para que tus IAs puedan usar este móvil.' : 'Tus chats, en tu servidor.'}</p>
        <label className="login-field">
          <IcLock size={18} />
          <input type="password" autoComplete="current-password" placeholder="Contraseña" value={pw} onChange={(e) => setPw(e.target.value)} autoFocus aria-label="Contraseña" />
        </label>
        {err && <div className="login-err">{err}</div>}
        <button type="submit" className="btn btn-primary btn-block btn-lg" disabled={!pw || cargando}>
          {cargando ? <span className="spin spin--inv" /> : 'Entrar'}
        </button>
        {MOCK && <p className="login-hint">Modo demostración: cualquier contraseña sirve.</p>}
      </form>
    </div>
  );
}
