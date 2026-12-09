/**
 * Copyright (c) 2026 Scott Leister
 * Original repository: https://github.com/scooterusa/meta-showandtell/
 * See the LICENSE file in the repository root.
 */
import {App} from '@wearables-ui-toolkit/mrbd';
import {createRoot} from 'react-dom/client';
import {StatusPage} from './StatusPage';
import './app.css';

function Root() {
  return (
    <App>
      <StatusPage />
    </App>
  );
}

createRoot(document.getElementById('root')!).render(<Root />);
