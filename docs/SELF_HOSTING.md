# Self-hosting Paddock

Paddock is self-hosted software. It runs entirely on your machine, has no accounts, and calls no cloud service or API. Results are computed locally by the simulator, stored locally, and served by one process.

## What it needs

- **Node.js 22.13 or later.** That is the only runtime requirement. SQLite is Node's built-in `node:sqlite`; the simulator is a WebAssembly file loaded by Node; fonts and assets are bundled with the web UI.
- **A built checkout.** Building needs the Rust toolchain, `wasm-bindgen-cli`, and pnpm (`scripts/bootstrap.sh` installs them inside the repo), then `pnpm build` and `scripts/build-wasm.sh`. The build fetches packages from the npm and crates.io registries. Running does not touch the network.

Paddock never makes an outbound connection at runtime. The test suite enforces this. `packages/server/test/no-cloud.test.ts` fails on any remote URL in runtime code, on any runtime dependency outside a reviewed list, and on any connection or DNS lookup beyond loopback during a full session, race, gauntlet, and standings run.

## Data directory and backups

Everything Paddock knows lives in one directory (`--data-dir`, `PADDOCK_DATA_DIR`, default `./data`):

```
paddock.db (+ -wal, -shm)   SQLite: entries, sessions, races, ratings, keys, jobs
entries/<id>.json           one file per entry (also the export format)
replays/, telemetry/        gzip JSON
operator-token              the operator secret (mode 0600)
paddock.lock                present while a process owns the directory
```

To back up, stop Paddock and copy the whole directory. Copying while it runs can catch the SQLite file mid-write. If you must back up live, use `sqlite3 paddock.db ".backup backup.db"` and copy the other files after. Entry files can be re-imported anywhere with `paddock entry import`.

Keep the directory private. Anyone who can read it can read the operator token and every entry.

## Running as a service (systemd)

```ini
# /etc/systemd/system/paddock.service
[Unit]
Description=Paddock
After=network.target

[Service]
User=paddock
WorkingDirectory=/opt/paddock
Environment=PADDOCK_DATA_DIR=/var/lib/paddock
Environment=PADDOCK_HOST=127.0.0.1
Environment=PADDOCK_PUBLIC_URL=https://paddock.example.com
ExecStart=/usr/bin/node packages/cli/dist/bin.js start --trust-proxy
Restart=on-failure
NoNewPrivileges=true
ProtectSystem=strict
ReadWritePaths=/var/lib/paddock

[Install]
WantedBy=multi-user.target
```

The one-time sign-in link for the web UI is printed to the journal (`journalctl -u paddock`). For a fresh one, run `paddock open --data-dir /var/lib/paddock` as the same user.

## On a LAN

```sh
paddock start --host 0.0.0.0 --public-url http://192.168.1.20:4700
```

- `--host` is the address Paddock listens on. The default is `127.0.0.1`, and on loopback nothing below applies.
- `--public-url` is the address people and agents type. Paddock answers only requests addressed to the loopback names or to that host (a guard against DNS rebinding). If you listen on every interface without a public URL, `paddock start` warns that it will only answer `localhost`.
- If you bind to one specific address (`--host 192.168.1.20`), that address is accepted even without `--public-url`.

## Behind a reverse proxy with TLS

Keep Paddock on loopback and let the proxy terminate TLS. With [Caddy](https://caddyserver.com), which gets certificates by itself:

```
# Caddyfile
paddock.example.com {
    reverse_proxy 127.0.0.1:4700
}
```

```sh
paddock start --host 127.0.0.1 --public-url https://paddock.example.com --trust-proxy
```

- WebSockets (`/ws`) and MCP over Streamable HTTP (`/mcp`) pass through as ordinary HTTP.
- With an `https` public URL the operator cookie is marked `Secure`.
- `--trust-proxy` makes Paddock honor `X-Forwarded-Host`, `X-Forwarded-Proto`, and `X-Forwarded-For`, so the client address used for rate limiting is the real one. Use it only when Paddock is reachable solely through the proxy. Otherwise a client could forge those headers.

## Docker

A proposed two-stage image is in [`packages/server/docker/`](../packages/server/docker/README.md): a Rust and Node build stage, a slim Node runtime as a non-root user, `/data` as a volume, and a health check. It is untested so far (see that README).

## Agents connecting remotely

On loopback, agents connect without credentials, as before. When Paddock listens beyond loopback or has a public URL, `/mcp` and `/api/tools/*` need an **agent key**:

```sh
paddock agent-key create --label laptop   # prints the key once and the connect lines
paddock agent-key list
paddock agent-key revoke <id>
```

Keys are stored as hashes and shown once. A missing or wrong key gets `401` with a message saying how to get one. `GET /api/connect` and `paddock start` print the exact lines:

```sh
export PADDOCK_AGENT_KEY=pak_...
claude mcp add --transport http paddock https://paddock.example.com/mcp --header "Authorization: Bearer $PADDOCK_AGENT_KEY"
codex mcp add paddock --url https://paddock.example.com/mcp --bearer-token-env-var PADDOCK_AGENT_KEY
```

- Claude Code stores the header when the command runs.
- Codex reads the variable each time it starts, so keep `PADDOCK_AGENT_KEY` set where Codex runs.
- Run tokens and the benchmark lock work as before, on top of the key.
- The stdio form (`paddock mcp`) runs on the server machine and needs no key.

## What the operator sign-in protects

The web UI and its files are public; they contain no data. Every operator API call needs the operator cookie, which a browser gets only by opening a one-time sign-in link. That link is printed to the terminal that started Paddock (or by `paddock open`) and is never sent to anyone else. CLI commands on the server machine use the token in the data directory.

### Sign-in pauses

Paddock counts failed sign-in attempts per client address (behind `--trust-proxy`, the first `X-Forwarded-For` entry). After 20 wrong tokens, agent keys, or sign-in links within a minute, that address is paused for 5 minutes, and any further wrong attempt during the pause is refused and extends it.

A pause never locks out someone who holds a valid credential. A browser that is already signed in keeps working, the `paddock` CLI keeps working (it uses the operator token), agents with a valid key keep working, and a fresh link from `paddock open` still signs a browser in. On a single machine every local process shares 127.0.0.1, so this matters: a program that guesses badly cannot lock you out of your own UI.

A browser with no cookie sees "Sign-in paused" with the time left; the UI reads it from `sign_in_paused_s` in `/api/health`. If a CLI command itself is refused (for example because `<data>/operator-token` no longer matches the running server), it prints `sign-in paused` with the time to wait and exits with status 75.

The pause is a speed bump, not what keeps Paddock safe. What keeps it safe is the length of the secrets: the operator token is 256 random bits, agent keys at least 200, and sign-in links 192 bits, used once, for 10 minutes. At 100,000 guesses a second for a year, the chance of hitting the operator token is about 1 in 10⁶⁴.

Behind a proxy, have the proxy overwrite `X-Forwarded-For` instead of appending to it. If it appends, a client can put a made-up address first and never reach the limit.

## Threat model

Paddock is built for **one operator** who runs it for themselves, a team, or a lab.

- **Self-declared identity.** Agent identity (model and harness names) is self-declared and not verified.
- **Agent keys.** Keys keep strangers who can reach the port from using the agent tools. They do not tell agents apart for scoring, and a key holder can run sessions.
- **Benchmark runs.** For a run that has to be trustworthy, use the benchmark lock and one run token per session. Also run the agent where it cannot read the data directory: anything that can read it has the operator token.
- **The open internet.** Paddock is not hardened for direct exposure. Put it behind a TLS reverse proxy, keep it on loopback behind that proxy, and consider adding the proxy's own access control.
- **Plain HTTP.** Over plain HTTP on a LAN, keys and the operator cookie travel unencrypted, so use it only on networks you trust.
