/**
 * The driver lab's page (`pnpm --filter @gt3/web build:lab`): lab.html built as the showcase's page
 * is (vite.showcase.config.ts), into the same dist-showcase/ beside it, after it. `gt3 lab export`
 * copies only lab.html, written as the bundle's index.html, and the files it references (its
 * script, its stylesheet and the fonts that names) next to the bundle's data/ folder, so a lab
 * bundle opens at its index.html and holds nothing of the showcase's page.
 */
import { staticPage } from './vite.showcase.config';

export default staticPage('lab');
