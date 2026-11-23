import trackGeometryJson from '../fixtures/track.geometry.json';
import { parseTrackGeometry } from './lib/fixtures';

// Validated with the shared Ajv validators at startup, which also proves they bundle for the browser.
const sampleTrack = parseTrackGeometry(trackGeometryJson);

export function App() {
  return (
    <main className="shell">
      <h1 className="title">Paddock</h1>
      <p className="subtitle">
        Sample track: {sampleTrack.name}, {Math.round(sampleTrack.length_m)} m,{' '}
        {sampleTrack.corners.length} corners
      </p>
    </main>
  );
}
