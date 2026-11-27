/**
 * The owner of a data directory: the one process that holds its lock, opens
 * it, and runs the full server (HTTP, WebSocket, MCP, UI) on a port that it
 * records in the lock so clients can find it.
 */
import { DEFAULT_PORT } from './config.js';
import type { PathsConfig } from './config.js';
import type { GauntletParams } from './gauntlet.js';
import { startServer, type RunningServer } from './http.js';
import { Paddock } from './paddock.js';
import { WorkerSimPool, defaultPoolSize } from './sim-pool.js';
import { loadEngine, type SimSpec } from './sim-spec.js';
import type { Logger } from './tracks.js';

export interface OwnerOptions {
  paths: PathsConfig;
  sim: SimSpec;
  /** Label for /api/health. */
  simBackend: string;
  port?: number;
  host?: string;
  /** If the port is taken, listen on a free one instead (paddock mcp). */
  portFallback?: boolean;
  allowOrigins?: string[];
  /** argv that runs the paddock CLI, for the stdio connect lines. */
  cliCommand?: string[];
  /** The origin people and agents use (reverse proxy or LAN name). */
  publicUrl?: string;
  /** Honor X-Forwarded-* headers from a reverse proxy. */
  trustProxy?: boolean;
  /** Turn the benchmark lock on at start. */
  benchmarkLock?: boolean;
  /** `--team-only`: free play closed to agents for as long as the server runs. */
  teamOnly?: boolean;
  poolSize?: number;
  log?: Logger;
  gauntlet?: Partial<GauntletParams>;
}

export interface Owner {
  paddock: Paddock;
  server: RunningServer;
  url: string;
  close(): Promise<void>;
}

/**
 * Takes the data directory and serves it. Throws DataDirLocked if another live
 * process owns it, and the listen error (e.g. EADDRINUSE) if the port is taken
 * and portFallback is off.
 */
export async function startOwner(options: OwnerOptions): Promise<Owner> {
  const engine = await loadEngine(options.sim);
  const pool = new WorkerSimPool(options.sim, options.poolSize ?? defaultPoolSize());
  const paddock = await Paddock.open({
    dataDir: options.paths.dataDir,
    tracksDir: options.paths.tracksDir,
    rulesetPath: options.paths.rulesetPath,
    baselinesDir: options.paths.baselinesDir,
    noiseFloorPath: options.paths.noiseFloorPath,
    tipCatalogPath: options.paths.tipCatalogPath,
    sim: engine,
    pool,
    simBackend: options.simBackend,
    ...(options.log ? { log: options.log } : {}),
    ...(options.gauntlet ? { gauntlet: options.gauntlet } : {}),
    ...(options.teamOnly ? { teamOnly: true } : {}),
  });
  let server: RunningServer;
  try {
    if (options.benchmarkLock) paddock.setBenchmarkLock(true);
    const common = {
      paddock,
      host: options.host,
      webDistDir: options.paths.webDistDir,
      allowOrigins: options.allowOrigins ?? [],
      ...(options.cliCommand ? { cliCommand: options.cliCommand } : {}),
      ...(options.publicUrl ? { publicUrl: options.publicUrl } : {}),
      trustProxy: options.trustProxy === true,
    };
    try {
      server = await startServer({ ...common, port: options.port ?? DEFAULT_PORT });
    } catch (err) {
      if (!options.portFallback || (err as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw err;
      server = await startServer({ ...common, port: 0 });
    }
    paddock.lock.setPort(server.port, server.connectHost);
  } catch (err) {
    await paddock.close();
    throw err;
  }
  let closing: Promise<void> | undefined;
  return {
    paddock,
    server,
    url: server.url,
    close() {
      closing ??= (async () => {
        try {
          paddock.lock.setPort(null);
          await server.close();
        } finally {
          // Releases the lock even if the HTTP side failed to close.
          await paddock.close();
        }
      })();
      return closing;
    },
  };
}
