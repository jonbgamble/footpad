# `ts/` Build & Package Layout

Build runner: `./ts/build` (sources in `ts/.build/src/`).

```bash
./ts/build          # full build + manifests
./ts/build -w       # watch mode (<space> triggers clean rebuild)
./ts/build -wd      # watch mode + dev HTTP server (default :8000, or -d=<port>)
./ts/build -np      # minified prod build, skip pnpm install
./ts/build --tsc    # typecheck only
./ts/build lib      # single package (does NOT emit manifests)
```

All `ts/build` output is teed in plain text to `ts/.build/build/dev.log`. Only an unqualified full build writes `www/hashed/manifest.<hash>.json` and updates the `www/manifest.json` symlink.

## Workspace Packages

- pnpm workspace (`pnpm-workspace.yaml`: `ts/*`, excluding `ts/.build`).
- Split packages along **runtime and loading boundaries** (e.g. shared `lib`, separate entry/worker packages), not third-party deps.
- Use `dependencies` with `"workspace:*"` for sibling packages; no `devDependencies`.
- Each package needs `tsconfig.json` extending `../tsconfig.base.json`.
- `exports` must supply `types` + `import.default` (`./dist/*`) for `tsc --build`, and `import.source` (`./src/*`) for esbuild (`conditions: ['source']`).

### Package Responsibilities & Boundaries

- **`lib`** (no deps) — Pure ES2022 shared types, protocol, deterministic simulation, and manifest/asset URLs (`asset.ts`, `mapLoader.ts`). Non-browser runtimes inject an `AssetSource` into `initManifest()`.
- **`shard`** (`-> lib`) — Transport-agnostic gameplay server core (no DOM, no Babylon) that runs identically in a Web Worker (`shard.worker.ts`) and a future Node server wrapper.
- **`client`** (`-> lib`, Babylon.js) — Embeddable game client with zero knowledge of editor chrome or `/dev/*` endpoints. **Never** imports `shard`; the single-player worker is resolved strictly by runtime URL via `jsUrl('shard.worker')`. Pure runtime requests always go through `assetUrl()` (hashed URLs only).
- **`editor`** (`-> client, lib`, Babylon.js) — Browser authoring/dev shell mounting `client` alongside authoring modes (owns `/dev/*` calls and mutable authoring I/O).
- **`nodejs`** (Node-only) — Process wrappers packaged for Node rather than the DOM (`nodejs.devServer.ts` now; future `nodejs.shardServer.ts` wrapping `shard`).

**Conventions:**

- Relative imports use explicit `.ts` extensions (enforced by `oxlint`; `tsc` rewrites them via `rewriteRelativeImportExtensions`).
- Throwaway harnesses (`*.jig.ts`) may live in any package but must not be imported across package boundaries.

## `package.json` `"build"` Directives

Path resolution (micromatch globs supported):

- `bundle`: package-relative.
- `sync` / `hash`: leading `/` is repo-root-relative; otherwise package-relative.

### `bundle`

String or array of package-relative browser entry points.

- Emits flat ESM bundles into `www/js/<name>.<HASH>.js` (+ shared `lib.<HASH>.js` chunks).
- **Rule:** name a package's primary bundled entry `<pkg>.ts` (`client.ts`, `editor.ts`) and prefix any secondary bundled entry with `<pkg>.` (`shard.worker.ts`) so emitted bundle URLs trace back to their source package and avoid flat-dir collisions. Non-entry basenames are unsegmented `camelCase` (multi-segment extensions like `.worker.ts` and `.jig.ts` are fine).

### `dev`

Package-relative Node entry point (e.g. `src/nodejs.devServer.ts` in `ts/nodejs`). Bundled separately for Node without code splitting to `ts/.build/build/devServer.mjs`, and restarted by `-d` whenever rebuilt cleanly.

### `sync`

`{ "<src-glob>": "<dest-dir>" }` — copies unmanaged files (e.g. large `node_modules` wasm/js) into `www/` and syncs changes in watch mode.

### `hash`

String, array, or `{ "path": "<glob>", "catalog"?: "<path>" }`.

- Creates relative content-hashed symlinks in `www/hashed/<name>.<hash><ext>`.
- **Rule:** all hashed sources must live under `/www` so `www/` deploys self-contained to nginx.
- `catalog`: rewrites matching paths in a static file to `hashed/...` URLs and writes the hashed copy to `www/hashed/`.

## Manifest & Runtime URLs

- `www/manifest.json`: relative symlink to `hashed/manifest.<hash>.json`, containing `info`, `js`, and `hashed` maps.
- The `-d` dev server resolves `www/manifest.json` and injects `<link id="footpad-manifest" rel="preload" as="fetch" crossorigin href="...">`, stylesheet, `modulepreload` chunks, and entry script into `<head>`.
- Call `await initManifest()` at entry startup (`lib/asset`) on both main thread and Web Worker so `assetUrl()` and `jsUrl()` resolve identical hashed URLs.
- `/assets/hashed/*` and `/assets/js/*` are served `immutable`.
