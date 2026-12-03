import { createRoot } from 'react-dom/client';

import './site.css';
import { browserSupported } from './browser-support.ts';
import { UnsupportedBrowser } from './components/UnsupportedBrowser.tsx';
import { InstallPage } from './InstallPage.tsx';

const container = document.getElementById('root');
if (container === null) {
  throw new Error('the page has no root');
}

createRoot(container).render(
  browserSupported() ? <InstallPage /> : <UnsupportedBrowser current="extension" />,
);
