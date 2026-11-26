/**
 * The showcase inside the app, in fixture mode: the same page the exported
 * bundle is, reading the fixture bundle's data files (served beside the app
 * at showcase/data/), with its routes under #/showcase. The fixture teams were
 * played by scripted agents, so the page says it is a demonstration.
 */
import { useMemo } from 'react';
import { href, navigate } from '../lib/router';
import { bundleSource } from '../showcase/data';
import { RevealProvider } from '../showcase/reveal';
import type { ShowcaseRoute } from '../showcase/route';
import { ShowcasePage, type ShowcaseNav } from '../showcase/ShowcasePage';

/** Where the app serves the fixture bundle's root (vite.config.ts). */
const BASE = 'showcase/';
const source = bundleSource(BASE);

export function ShowcaseScreen({ sub }: { sub: ShowcaseRoute }) {
  const nav = useMemo<ShowcaseNav>(
    () => ({
      route: sub,
      href: (r) => href({ name: 'showcase', sub: r }),
      go: (r, opts) => navigate({ name: 'showcase', sub: r }, opts),
      mark: (r) => history.replaceState(history.state, '', href({ name: 'showcase', sub: r })),
    }),
    [sub],
  );
  return (
    <div className="screen-showcase" data-testid="screen-showcase">
      <RevealProvider>
        <ShowcasePage source={source} nav={nav} demonstration />
      </RevealProvider>
    </div>
  );
}
