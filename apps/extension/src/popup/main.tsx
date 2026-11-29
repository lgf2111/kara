import { createRoot } from 'react-dom/client';

import { createPopupController } from '../popup.ts';
import { App } from './App.tsx';
import './popup.css';

/**
 * The popup's entry point. The document is a mount node. The theme-color meta
 * is filled from the shared token by the theme toggle, so no HTML file carries
 * a literal colour.
 */

const mount = document.getElementById('root');
if (mount === null) {
  throw new Error('the popup has no #root');
}

createRoot(mount).render(<App controller={createPopupController()} />);
