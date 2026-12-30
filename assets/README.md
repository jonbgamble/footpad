# Asset Organization & Naming

Conventions for Footpad's asset storage, naming, and runtime prop/map architecture. See [MODELS.md](MODELS.md) for base rigs, [OUTFITS.md](OUTFITS.md) for wearable outfits/dyes, [MAPS.md](MAPS.md) for tactical map internals, and [bin/README.md](bin/README.md) for the Blender conversion CLI.

## 1. Directory Layout

Offline sources live under `assets/`; client-ready runtime outputs mirror the same split under `www/` (never serving `assets/*`):

- `mesh/` — mesh-only `.glb`s (rest pose, no animations, externalized `.webp` textures).
- `anim/` — rig-only animation clip `.glb`s for shared skeletons (e.g. Mixamo humanoids).
- `tex/` — standalone `.webp` textures.
- `bundles/` — consolidated `.glb`s containing more than one split (`mesh-anim`, `mesh-tex`, `mesh-anim-tex`). Used for assets whose animations are bespoke rather than retargeted (animated props, standalone creatures) or whose textures remain embedded.
- `maps/` _(runtime under `www/maps/`)_ — hand-editable JSON prop catalogs and `MapDef` files shared by the browser client and Node shard.
- `inbox/` _(offline under `assets/inbox/`)_ — unsplit imports and reference art.

Keep directories flat for now.

## 2. Filename Convention

Every media file uses lowercase, dot-delimited metadata fields with dashes inside fields (never spaces):

```text
<kind>.<descriptor>.<splits>.<ext>
```

- **`<kind>`:** `unit` or `prop` (extend cleanly if new top-level categories such as `audio` are added).
- **`<descriptor>`:** kebab-case identifier ordered from **general → specific** (`human-female`, `humanoid-idle-nervous`, `oak-tree-bark`):
  - Name specific character/outfit meshes by species/subject (`human-female`, `human-male`, `thief-leather`), while prefixing shared animation clips by skeleton family (`humanoid-walk`, `humanoid-idle-nervous`) since clips retarget across species sharing a rig.
  - Include the material slot or map channel in texture descriptors (`oak-tree-bark`, `thief-leather-albedo`) so all files keep the same field count.
- **`<splits>`:** hyphen-joined subset of `mesh`, `anim`, `tex` in that fixed order:
  - Single-split files go in `mesh/`, `anim/`, or `tex/`:
    - `unit.human-female.mesh.glb`
    - `unit.humanoid-walk.anim.glb`
    - `prop.oak-tree-bark.tex.webp`
  - Multi-split files go in `bundles/`:
    - `prop.windmill.mesh-anim.glb`
    - `prop.oak-tree.mesh-anim-tex.glb`

## 3. Props, Colliders & Map Editor Direction

- **Prop catalogs:** Hand-editable JSON under `www/maps/` mapping prop archetype IDs to a `mesh/` or `bundles/` render asset, optional `.webp` texture/tint overrides, embedded animation names, and tactical colliders (`box`, `cylinder`, or low-poly indexed `mesh`).
- **Prop animations:** Keep bespoke prop animations (swaying trees, spinning windmills, opening doors/gates) inside the prop's `.glb` in `bundles/` rather than splitting into `anim/`, since props rarely share retargetable skeletons.
- **Detailed LOS & cover without Babylon on the server:** Author or decimate lightweight collider meshes (`COL_*` sub-meshes stripped from visual `.glb`s during offline conversion) into indexed triangle data (`ColliderShape` `kind: 'mesh'`). `TacticalWorld` in `ts/lib` runs pure-TS raycasts and cylinder checks on those colliders directly, giving accurate doorways, arches, and angled cover without runtime `.glb` parsing or Babylon on `ts/server`.
- **Editor (`/editor`):** A standalone workspace package (`ts/editor`, entry `editor.main.ts`) served at `/editor` by the dev server, sharing `MapRenderer` and `TacticalWorld` from `client` and `lib`. Uses browser file input/download for local `MapDef` JSON round-tripping without server write endpoints, with tools for prop placement, heightfield sculpting, zones, waypoints, and live path/LOS testing.
