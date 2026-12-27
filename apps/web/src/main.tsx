import '@fontsource/ibm-plex-mono/400.css';
import '@fontsource/ibm-plex-mono/500.css';
import '@fontsource/ibm-plex-mono/600.css';
import '@xyflow/react/dist/style.css';
import './styles.css';
import './studioDesign.css';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App.js';
import { InteractionProvider } from './interaction/InteractionContext.js';
import { PlanTransfer } from './PlanTransfer.js';
import { SnapshotBar } from './SnapshotBar.js';
import { StudioProvider } from './studio/StudioContext.js';
import { applyCachedThemeEarly } from './studio/themeRuntime.js';

applyCachedThemeEarly();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <StudioProvider>
      <InteractionProvider>
        <App />
        {!document.documentElement.dataset['snapshot'] && <PlanTransfer />}
        {document.documentElement.dataset['snapshot'] && <SnapshotBar />}
      </InteractionProvider>
    </StudioProvider>
  </StrictMode>,
);
