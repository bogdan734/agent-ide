# agent-ide

Working name. A cockpit for running coding agents in parallel on one git repository, on your machine or on a server over SSH. Every agent gets its own git worktree; you review, gate and merge the results from one screen.

Status: spike, not usable yet.

## Develop

```sh
npm install
scripts/check
```

`scripts/check` runs the type check and the unit tests. End-to-end tests need Docker and are off by default: `COCKPIT_E2E=1 npx vitest run test/e2e`.

Node 22.12 or newer: Electron's installer needs it. On an older Node, `npm install` warns and the first `npm run app` fails with `ERR_REQUIRE_ESM`.

## Run

```sh
npm run app
```

Builds into `out/` and opens the window. The page can only call what the preload script exposes, and Electron refuses every other IPC channel.

## Licence

Apache-2.0, see [LICENSE](LICENSE).
