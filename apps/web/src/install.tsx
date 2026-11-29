import { createRoot } from 'react-dom/client';

import './site.css';
import { InstallPage } from './InstallPage.tsx';

const container = document.getElementById('root');
if (container === null) {
  throw new Error('the page has no root');
}

createRoot(container).render(<InstallPage />);
