import { createRoot } from 'react-dom/client';

import './site.css';
import { browserSupported } from './browser-support.ts';
import { UnsupportedBrowser } from './components/UnsupportedBrowser.tsx';
import { YoutubePage } from './YoutubePage.tsx';

const container = document.getElementById('root');
if (container === null) {
  throw new Error('the page has no root');
}

createRoot(container).render(
  browserSupported() ? <YoutubePage /> : <UnsupportedBrowser current="youtube" />,
);
