import '@fontsource/ibm-plex-mono/400.css';
import '@fontsource/ibm-plex-mono/500.css';
import '@fontsource/ibm-plex-mono/600.css';
import '@fontsource/ibm-plex-sans/400.css';
import '@fontsource/ibm-plex-sans/500.css';
import '@fontsource/ibm-plex-sans/600.css';
import '@fontsource/syne/700.css';
import '@fontsource/syne/800.css';
import '@xyflow/react/dist/style.css';
import './styles.css';
import './studioDesign.css';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App.js';
import { InteractionProvider } from './interaction/InteractionContext.js';
import { StudioProvider } from './studio/StudioContext.js';
import { applyCachedThemeEarly } from './studio/themeRuntime.js';

applyCachedThemeEarly();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <StudioProvider>
      <InteractionProvider>
        <App />
      </InteractionProvider>
    </StudioProvider>
  </StrictMode>,
);
