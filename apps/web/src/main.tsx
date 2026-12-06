import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import App from './App.tsx';
import './index.css';
import { initializeCloudWatchRum } from './observability/cloudwatchRum.ts';
import { captureVisitSource } from './observability/visit-source.ts';

captureVisitSource();
initializeCloudWatchRum();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <BrowserRouter>
      <App />
    </BrowserRouter>
  </StrictMode>
);
