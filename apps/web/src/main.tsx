import React from 'react';
import ReactDOM from 'react-dom/client';
import { detectPlatform } from '@atlas/platform';
import { detectStorage } from '@atlas/data';
import { AtlasApp } from './app/AtlasApp';
import { TakeoffApp } from './takeoff/TakeoffApp';
import { ThemeProvider } from './app/theme';
import { EffectsProvider } from './app/effects';
import { TextStyleProvider } from './app/text-style';
import '@atlas/tokens/tokens.css';
import './styles/index.css';

/** Tauri tells every webview which window it is; the Takeoff window is the one labelled `takeoff`. */
function isTakeoffWindow(): boolean {
  const meta = (window as unknown as { __TAURI_INTERNALS__?: { metadata?: { currentWindow?: { label?: string } } } })
    .__TAURI_INTERNALS__?.metadata;
  return meta?.currentWindow?.label === 'takeoff';
}

const rootEl = document.getElementById('root');
if (!rootEl) throw new Error('Root element #root not found');

// The one place the runtime is decided. Everything above this line is written
// against the Platform port and never learns whether it's in a window or a tab.
const platform = detectPlatform();
const storage = detectStorage(platform.id);

ReactDOM.createRoot(rootEl).render(
  <React.StrictMode>
    <ThemeProvider>
      <EffectsProvider>
        <TextStyleProvider>
          {isTakeoffWindow() ? (
            <TakeoffApp platform={platform} />
          ) : (
            <AtlasApp platform={platform} storage={storage} />
          )}
        </TextStyleProvider>
      </EffectsProvider>
    </ThemeProvider>
  </React.StrictMode>,
);
