# Asset Organization & Naming

Conventions for Footpad's asset storage, naming, and runtime prop/map architecture. See [models.md](models.md) for base rigs, [outfits.md](outfits.md) for wearable outfits/dyes, [armor.md](armor.md) for the skinned armor overlay pipeline, [maps.md](maps.md) for tactical map internals, and [bin/README.md](bin/README.md) for the Blender conversion CLI.

## Body-Folder Convention (Unit Meshes & Overlays) - this section has been recently dumped in, keep an eye out for a better home or simply remove some of this once we develop familiarity with the process.

- **Folder per body archetype:** Group each base body mesh together with every outfit/armor overlay raycast against it under `mesh/unit.<species-variant>/` (mirrored in `assets/mesh/` and `www/mesh/`).
- **What stays inside the body folder:** Only body-coupled meshes — the base body `.glb`/`.blend` and any skinned armor/clothing overlays generated against that exact body shape. If a body changes, regenerate the overlays in its folder.
- **What stays shared in top-level `www/tex/`:** Tileable/procedural swatches (leather, cloth, metal, terrain, props) that don't depend on body geometry. Do not duplicate them per body folder.
- **Head attachments (`mesh/shared/`):** Hair lives outside body folders and attaches to `mixamorig:Head` across all compatible bodies. Brows and lashes can also be shared when bodies keep the same head shape; regenerate them per head shape if facial geometry changes.
- **Lips & makeup:** Paint/composite onto MPFB2's canonical `body` UV map (or use a tinted alpha decal) rather than floating mesh strips so they transfer across bodies sharing the UV layout and support runtime color tinting.
- **Current status:** `unit.human-female.mesh.glb`, `unit.human-male.mesh.glb`, and `unit.rogue-leather-f.mesh.glb` still sit flat in `www/mesh/` until the next body reorganization pass. Generation scripts have not been updated. IMPORTANT - at some point we probably need a "regenerate all outfits for a single base model" nuclear option script cli arg that runs all armor gen scripts for a new or updated body mesh.

## 1. Directory Layout

Offline sources live under `assets/`; client-ready runtime outputs mirror the same split under `www/` (never serving `assets/*`):

- `mesh/` — mesh-only `.glb`s (rest pose, no animations, externalized `.webp` textures). Props sit flat; unit bodies and their coupled overlays move into per-body folders (`mesh/unit.<species-variant>/`) with shared bone-socket gear/hair under `mesh/shared/`.
- `anim/` — rig-only animation clip `.glb`s for shared skeletons (e.g. Mixamo humanoids).
- `tex/` — standalone `.webp` textures (shared tileable outfit swatches, props, terrain).
- `bundles/` — consolidated `.glb`s containing more than one split (`mesh-anim`, `mesh-tex`, `mesh-anim-tex`). Used for assets whose animations are bespoke rather than retargeted (animated props, standalone creatures) or whose textures remain embedded.
- `maps/` _(runtime under `www/maps/`)_ — hand-editable JSON prop catalogs and `MapDef` files shared by the browser client and Node shard.
- `inbox/` _(offline under `assets/inbox/`)_ — unsplit imports and reference art.

Keep `anim/`, `tex/`, and `bundles/` flat for now.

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
- **Detailed LOS & cover without Babylon on the server:** Author or decimate lightweight collider meshes (`COL_*` sub-meshes stripped from visual `.glb`s during offline conversion) into indexed triangle data (`ColliderShape` `kind: 'mesh'`). `TacticalWorld` in `ts/lib` runs pure-TS raycasts and cylinder checks on those colliders directly, giving accurate doorways, arches, and angled cover without runtime `.glb` parsing or Babylon on `ts/shard`.
- **Editor (`/editor`):** A standalone workspace package (`ts/editor`, entry `editor.ts`) served at `/editor` by the dev server, sharing `MapRenderer` and `TacticalWorld` from `client` and `lib`. Uses browser file input/download for local `MapDef` JSON round-tripping without server write endpoints, with tools for prop placement, heightfield sculpting, zones, waypoints, and live path/LOS testing.
