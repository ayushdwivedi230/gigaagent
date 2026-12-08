import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import { ErrorBoundary } from './components/ErrorBoundary';
import { QuickActionOverlay } from './components/QuickActionOverlay';
import './styles.css';

const container = document.getElementById('root');
if (!container) throw new Error('Root element #root is missing from index.html');

const isQuickActionView = new URLSearchParams(window.location.search).get('view') === 'quick-action';

createRoot(container).render(
  <StrictMode>
    <ErrorBoundary>
      {isQuickActionView ? <QuickActionOverlay /> : <App />}
    </ErrorBoundary>
  </StrictMode>,
);
