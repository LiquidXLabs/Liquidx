import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import { App } from './App';
import { ClientApp } from './client/ClientApp';
import './styles.css';

// Two views over the same wallet and chain state: `/app` for clients, `/` for what happens underneath.
const isClientApp = window.location.pathname.replace(/\/+$/, '') === '/app';

createRoot(document.getElementById('root')!).render(<StrictMode>{isClientApp ? <ClientApp /> : <App />}</StrictMode>);
