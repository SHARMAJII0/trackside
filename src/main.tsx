import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import './styles.css';

window.addEventListener('beforeinstallprompt', (event) => {
  event.preventDefault();
  window.__pwaPrompt = event;
});

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>
);
