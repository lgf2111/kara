import { createRoot } from 'react-dom/client';

import { App } from './App.tsx';
import './onboarding.css';

const mount = document.getElementById('root');
if (mount === null) {
  throw new Error('the audio source page has no #root');
}

createRoot(mount).render(<App />);
