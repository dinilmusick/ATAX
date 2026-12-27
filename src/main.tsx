import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import { installAtaxFetchObserver } from './utils/ataxRequestTracker';
import './index.css';

try {
  installAtaxFetchObserver();
} catch {
  // Never block initial app mount if the host environment restricts global patching.
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
