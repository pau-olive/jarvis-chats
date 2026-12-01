import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@fontsource-variable/inter/wght.css';
import '@fontsource-variable/source-serif-4/wght.css';
import '@fontsource-variable/jetbrains-mono/wght.css';
import './styles.css';
import App from './App';
import { elegirBackend } from './config';

// en la APK: antes de pintar, elegir servidor (el principal o, si está bloqueado, el túnel de respaldo); en el navegador no espera nada
void elegirBackend().finally(() => {
  createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>);
});
