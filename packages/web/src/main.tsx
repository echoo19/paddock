import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { ensureTestApi } from './race/test-api';
import './styles/tokens.css';
import './styles/base.css';
import './styles/broadcast.css';
import './styles/screens.css';
import './styles/audit.css';
import './styles/showcase.css';
import './styles/analysis.css';
import './styles/collab.css';
import './styles/interact.css';
import './styles/agent.css';
import './styles/models.css';
import './styles/drive.css';
import './styles/entry.css';
import './styles/dash.css';
import './styles/team-dash.css';

// window.__gt3 exists from page load, with ready=false until a race draws.
ensureTestApi();

const root = document.getElementById('root');
if (!root) throw new Error('missing #root element');

createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
