# Project: GT3 in a container (proposed)

Status: **untested.** The Docker daemon was not running on the machine where this was written, so the image has not been built or run. The steps below are what it is designed to do; check them before relying on it. The repo-root `Dockerfile` belongs to the orchestrator; this one is a proposal for it.

## Build

From the repository root:

```sh
docker build -f packages/server/docker/Dockerfile -t gt3 .
```

The build stage installs the pinned Rust toolchain, `wasm-bindgen-cli`, and pnpm (the same versions as `scripts/versions.env`), then runs `pnpm install --frozen-lockfile`, `scripts/build-wasm.sh`, and `pnpm build`. It needs the network for those downloads. The runtime stage is `node:22-bookworm-slim` with only the built packages, their production dependencies, the WASM simulator, `rules/`, `tracks/`, the baseline entries, and the built web UI. It needs no network at runtime.

## Run

```sh
docker run -d --name gt3 \
  -p 4700:4700 \
  -v gt3-data:/data \
  -e GT3_PUBLIC_URL=http://localhost:4700 \
  gt3
docker logs gt3          # the one-time sign-in link for the web UI is printed here
```

- Data lives in the `/data` volume: entry files, `gt3.db`, replays, telemetry, the operator token. Back up the volume.
- The server listens on `0.0.0.0:4700` inside the container (`GT3_HOST`, `GT3_PORT`).
- `GT3_PUBLIC_URL` must be the address your browser and agents use: `http://localhost:4700` for a port published on this machine, `https://gt3.example.com` behind a TLS reverse proxy (add `--trust-proxy` to the command, see `docs/SELF_HOSTING.md`). Requests for any other host name are refused.
- Because the server is reachable beyond its own loopback, agents need an agent key:

  ```sh
  docker exec gt3 node packages/cli/dist/bin.js agent-key create --label laptop
  docker exec gt3 node packages/cli/dist/bin.js open      # a fresh sign-in link
  ```

  `agent-key create` prints the key once and the exact `claude mcp add` and `codex mcp add` lines.

- The container runs as the unprivileged `node` user and has a health check on `GET /api/health`.

To pass flags instead of environment variables, override the command: `docker run ... gt3 start --benchmark`.
