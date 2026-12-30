import React from 'react';
import ReactDOM from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import App from './App';
import { PublicStatus } from './pages/PublicStatus';
import { ToastProvider } from './components/Toast';
import { ThemeProvider } from './lib/theme';
import './index.css';
import '@xterm/xterm/css/xterm.css';

const qc = new QueryClient({ defaultOptions: { queries: { retry: 1, refetchOnWindowFocus: false } } });

// Share links (/s/<token>) open a public status page that needs no login.
const publicToken = /^\/s\/([A-Za-z0-9_-]{8,40})\/?$/.exec(location.pathname)?.[1];

// The service worker shows push notifications and makes Blockhost installable as an app. It caches nothing.
if ('serviceWorker' in navigator && isSecureContext && !publicToken) navigator.serviceWorker.register('/sw.js').catch(() => undefined);

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <ThemeProvider>
    <QueryClientProvider client={qc}>
      <BrowserRouter>
        <ToastProvider>
          {publicToken ? <PublicStatus token={publicToken} /> : <App />}
        </ToastProvider>
      </BrowserRouter>
    </QueryClientProvider>
    </ThemeProvider>
  </React.StrictMode>,
);
