/**
 * The driver lab's page (`pnpm --filter @gt3/web build:lab`): lab/index.html built as the showcase's
 * page is (vite.showcase.config.ts), into dist-lab/, which `gt3 lab export` copies next to the lab
 * bundle's data/ folder.
 */
import { staticPage } from './vite.showcase.config';

export default staticPage('lab');
