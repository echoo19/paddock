// Entry for the exported showcase page. It owns the whole hash and reads the bundle beside it.
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { IconContext } from '@phosphor-icons/react';
import { ensureTestApi } from './race/test-api';
import { installEngagement } from './interact/engaged';
import { RaceLook } from './race/RaceStage';
import { bundleSource } from './showcase/data';
import { ensureRegistry } from './showcase/registry';
import { RevealProvider } from './showcase/reveal';
import { ShowcaseStandalone } from './showcase/Standalone';
import { InteractionRoot } from './interact/Interact';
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

ensureTestApi();
// Nothing takes focus until the reader first presses or types in the page.
installEngagement();
ensureRegistry();

const root = document.getElementById('root');
if (!root) throw new Error('missing #root element');

createRoot(root).render(
  <StrictMode>
    <IconContext.Provider value={{ weight: 'regular', size: 16 }}>
      <InteractionRoot>
        <RaceLook.Provider value="minimal">
          <RevealProvider>
            <ShowcaseStandalone source={bundleSource('')} />
          </RevealProvider>
        </RaceLook.Provider>
      </InteractionRoot>
    </IconContext.Provider>
  </StrictMode>,
);
