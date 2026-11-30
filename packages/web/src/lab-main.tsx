/**
 * The exported lab page (lab.html, built by vite.lab.config.ts): the lab bundle's own HTML file,
 * which `gt3 lab export` writes as the bundle's index.html, a second entry point beside the
 * showcase's. It owns the whole hash and reads the bundle beside it.
 */
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { IconContext } from '@phosphor-icons/react';
import { ensureTestApi } from './race/test-api';
import { installEngagement } from './interact/engaged';
import { RaceLook } from './race/RaceStage';
import { labSource } from './driverlab/data';
import { LabPage } from './driverlab/LabPage';
import { ensureRegistry } from './showcase/registry';
import { InteractionRoot } from './interact/Interact';
import './styles/tokens.css';
import './styles/base.css';
import './styles/broadcast.css';
import './styles/screens.css';
import './styles/audit.css';
import './styles/showcase.css';
import './styles/analysis.css';
import './styles/interact.css';
import './styles/agent.css';
import './styles/drive.css';
import './styles/entry.css';
import './styles/lab.css';
import './styles/dash.css';

ensureTestApi();
// The reader's first press or key in the page: until then nothing here takes the focus.
installEngagement();
ensureRegistry();

const root = document.getElementById('root');
if (!root) throw new Error('missing #root element');

createRoot(root).render(
  <StrictMode>
    <IconContext.Provider value={{ weight: 'regular', size: 16 }}>
      <InteractionRoot>
        <RaceLook.Provider value="minimal">
          <LabPage source={labSource('')} />
        </RaceLook.Provider>
      </InteractionRoot>
    </IconContext.Provider>
  </StrictMode>,
);
