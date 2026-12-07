import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './app/App.tsx';
import { RootErrorBoundary } from './components/common/RootErrorBoundary.tsx';
import { logUiError } from './utils/runtimeEnv.ts';
import './styles/index.css';

const rootElement = document.getElementById('root');

if (!rootElement) {
  logUiError('root', new Error('Root mount element "#root" was not found.'));
} else {
  createRoot(rootElement).render(
    <StrictMode>
      <RootErrorBoundary>
        <App />
      </RootErrorBoundary>
    </StrictMode>,
  );
}
