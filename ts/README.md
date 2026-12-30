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

All `ts/build` output is teed in plain text to `ts/.build/build/dev.log`. Only an unqualified full build writes `www/js/manifest.json` and `www/js/manifest.<hash>.js`.

## Workspace Packages

- pnpm workspace (`pnpm-workspace.yaml`: `ts/*`, excluding `ts/.build`).
- Split packages along **runtime and loading boundaries** (e.g. shared `lib`, separate entry/worker packages), not third-party deps.
- Use `dependencies` with `"workspace:*"` for sibling packages; no `devDependencies`.
- Each package needs `tsconfig.json` extending `../tsconfig.base.json`.
- `exports` must supply `types` + `import.default` (`./dist/*`) for `tsc --build`, and `import.source` (`./src/*`) for esbuild (`conditions: ['source']`).

## `package.json` `"build"` Directives

Path resolution (micromatch globs supported):

- `bundle`: package-relative.
- `sync` / `hash`: leading `/` is repo-root-relative; otherwise package-relative.

### `bundle`

String, array, or `{ "module": "...", "inline": "..." }` (no globs when `inline` is used).

- Emits flat ESM bundles into `www/js/<name>.<HASH>.js` (+ shared `lib.<HASH>.js` chunks).
- **Rule:** prefix every entry filename with `<pkg>.` (e.g. `client.main.ts`, `client.shard.worker.ts`) to avoid flat-dir collisions.
- `inline` compiles a TS snippet into `manifest.json` for server-side HTML injection.

### `sync`

`{ "<src-glob>": "<dest-dir>" }` — copies unmanaged files (e.g. large `node_modules` wasm/js) into `www/` and syncs changes in watch mode.

### `hash`

String, array, or `{ "path": "<glob>", "omit"?: true, "catalog"?: "<path>" }`.

- Creates relative content-hashed symlinks in `www/hashed/<name>.<hash><ext>`.
- **Rule:** all hashed sources must live under `/www` so `www/` deploys self-contained to nginx.
- `omit: true`: server `manifest.json` only (excluded from client `manifest.<hash>.js`).
- `catalog`: rewrites matching paths in a static file to `hashed/...` URLs and writes the hashed copy to `www/hashed/`.

## Manifests & Runtime URLs

- `www/js/manifest.json`: read by the `-d` dev server to inject stylesheet, `manifest.<hash>.js`, `modulepreload` chunks, and entry script into `index.html`.
- `www/js/manifest.<hash>.js`: sets `window.footpad.manifest`. Resolve runtime URLs via `assetUrl()` / `jsUrl()` in `ts/client/src/asset.ts`.
- `/assets/hashed/*` and hashed `/assets/js/*` are served `immutable`.
