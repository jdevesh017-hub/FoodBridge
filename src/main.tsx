import {createRoot} from 'react-dom/client';
import {lazy, Suspense} from 'react';
import App from './App.tsx';
import { ErrorBoundary } from './components/common/ErrorBoundary';
import './index.css';

const AdminPortal = lazy(() => import('./components/admin/AdminPortal'));
const adminPath = window.location.pathname.replace(/\/$/, '') === '/admin';

createRoot(document.getElementById('root')!).render(
  <ErrorBoundary>
    {adminPath ? <Suspense fallback={<p role="status">Loading…</p>}><AdminPortal /></Suspense> : <App />}
  </ErrorBoundary>
);
