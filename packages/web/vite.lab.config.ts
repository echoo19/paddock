/**
 * The driver lab's page (`pnpm --filter @gt3/web build:lab`): lab.html built as the showcase's page
 * is (vite.showcase.config.ts), into the same dist-showcase/ beside it, after it. `gt3 lab export`
 * copies dist-showcase/ next to the lab bundle's data/ folder, so a lab bundle opens at lab.html.
 */
import { staticPage } from './vite.showcase.config';

export default staticPage('lab');
