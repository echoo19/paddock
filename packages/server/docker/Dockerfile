# syntax=docker/dockerfile:1.7
#
# Proposed container image for Paddock (the repo-root Dockerfile is the
# orchestrator's). Build from the repository root:
#
#   docker build -f packages/server/docker/Dockerfile -t paddock .
#
# Stage 1 builds everything the documented way (Rust + wasm-bindgen for the
# simulator, pnpm for the TypeScript packages). Stage 2 is Node only: the built
# packages, the WASM simulator, rules, tracks, and baseline entries. Nothing in
# the runtime stage needs the network.

ARG NODE_VERSION=22.17.0

FROM node:${NODE_VERSION}-bookworm AS build
# Same pins as scripts/versions.env and rust-toolchain.toml.
ARG RUST_TOOLCHAIN=1.100.0
ARG WASM_BINDGEN_VERSION=0.2.130
ARG PNPM_VERSION=12.23.0
ENV CARGO_HOME=/opt/cargo RUSTUP_HOME=/opt/rustup PATH=/opt/cargo/bin:$PATH
RUN curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs \
      | sh -s -- -y --no-modify-path --profile minimal --default-toolchain "${RUST_TOOLCHAIN}" \
 && rustup target add wasm32-unknown-unknown \
 && cargo install wasm-bindgen-cli --version "${WASM_BINDGEN_VERSION}" --locked \
 && npm install -g "pnpm@${PNPM_VERSION}"
WORKDIR /src
COPY . .
RUN pnpm install --frozen-lockfile \
 && bash scripts/build-wasm.sh \
 && pnpm build \
 && mkdir -p tracks packages/baselines/entries
# Keep only the runtime dependencies of the CLI and what it depends on.
RUN rm -rf node_modules packages/*/node_modules \
 && pnpm --filter "@paddock/cli..." install --frozen-lockfile --prod

FROM node:${NODE_VERSION}-bookworm-slim AS runtime
ENV NODE_ENV=production \
    PADDOCK_SIM=wasm \
    PADDOCK_DATA_DIR=/data \
    PADDOCK_HOST=0.0.0.0 \
    PADDOCK_PORT=4700 \
    PADDOCK_PUBLIC_URL=http://localhost:4700
WORKDIR /app
# The repo layout is kept: the server finds rules/, tracks/, the WASM pkg, and
# the web UI relative to the directory holding pnpm-workspace.yaml.
COPY --from=build /src/package.json /src/pnpm-workspace.yaml ./
COPY --from=build /src/node_modules ./node_modules
COPY --from=build /src/packages/shared/package.json packages/shared/package.json
COPY --from=build /src/packages/shared/dist packages/shared/dist
COPY --from=build /src/packages/shared/node_modules packages/shared/node_modules
COPY --from=build /src/packages/server/package.json packages/server/package.json
COPY --from=build /src/packages/server/dist packages/server/dist
# The inspection's noise floors and the briefing tip catalog: data files the server reads at startup.
COPY --from=build /src/packages/server/audit packages/server/audit
COPY --from=build /src/packages/server/briefing packages/server/briefing
COPY --from=build /src/packages/server/node_modules packages/server/node_modules
COPY --from=build /src/packages/cli/package.json packages/cli/package.json
COPY --from=build /src/packages/cli/dist packages/cli/dist
COPY --from=build /src/packages/cli/node_modules packages/cli/node_modules
COPY --from=build /src/packages/web/dist packages/web/dist
COPY --from=build /src/packages/baselines/entries packages/baselines/entries
COPY --from=build /src/crates/sim-wasm/pkg crates/sim-wasm/pkg
COPY --from=build /src/rules rules
COPY --from=build /src/tracks tracks
RUN mkdir -p /data && chown node:node /data
USER node
VOLUME ["/data"]
EXPOSE 4700
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:4700/api/health').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
ENTRYPOINT ["node", "packages/cli/dist/bin.js"]
CMD ["start"]
