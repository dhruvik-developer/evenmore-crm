import './utils/randomUUIDPolyfill';
import { StrictMode, lazy, Suspense } from 'react';
import { createRoot } from 'react-dom/client';
import './styles/globals.css';
import AppSplash from './components/common/AppSplash';

// Automatically reload stale tabs when dynamic chunks are updated after a release (Item 98)
window.addEventListener('vite:preloadError', (event) => {
  event.preventDefault();
  window.location.reload();
});

const App = lazy(() => import('./App.jsx'));

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <Suspense fallback={<AppSplash />}><App /></Suspense>
  </StrictMode>
);
