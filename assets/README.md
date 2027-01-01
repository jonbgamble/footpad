# Asset Organization & Naming

Conventions for Footpad's asset storage, naming, and runtime prop/map architecture. See the other markdowns in `assets/` for unit/creature base models, outfit overlays, props, maps, and the `assets/bin/` conversion CLI.

## Body-Folder Convention (Unit Meshes & Overlays)

- **Folder per body archetype:** Group each base body mesh together with every body-coupled overlay generated against it under `mesh/unit.<species-variant>/` (mirrored in `assets/mesh/` and `www/mesh/`). Differentiate distinct body shapes by variant name (e.g. `unit.human-female`, `unit.human-female-thin`, `unit.human-male`) rather than numeric suffixes.
- **What stays inside the body folder:** Only body-coupled meshes — the base body `.glb`/`.blend` (and source `.fbx`) plus any skinned overlays generated against that exact body shape. If a body changes, regenerate the overlays in its folder.
- **What stays shared in top-level `www/tex/`:** Tileable/procedural swatches (leather, cloth, metal, terrain, props) that don't depend on body geometry. Do not duplicate them per body folder.
- **Head attachments (`mesh/shared/`):** Hair lives outside body folders and attaches to `mixamorig:Head` across all compatible bodies. Brows and lashes can also be shared when bodies keep the same head shape; regenerate them per head shape if facial geometry changes.
- **Lips & makeup:** Paint/composite onto MPFB2's canonical `body` UV map (or use a tinted alpha decal) rather than floating mesh strips so they transfer across bodies sharing the UV layout and support runtime color tinting.

## 1. Directory Layout

Offline sources live under `assets/`; client-ready runtime outputs mirror the same split under `www/` (never serving `assets/*`):

- `mesh/` — mesh-only `.glb`s (rest pose, no animations, externalized `.webp` textures). Props sit flat; unit bodies and their coupled overlays move into per-body folders (`mesh/unit.<species-variant>/`) with shared bone-socket gear/hair under `mesh/shared/`.
- `anim/` — rig-only animation clip `.glb`s for shared skeletons (e.g. Mixamo humanoids).
- `tex/` — standalone `.webp` textures (shared tileable outfit swatches, props, terrain).
- `bundles/` — consolidated `.glb`s containing more than one split (`mesh-anim`, `mesh-tex`, `mesh-anim-tex`). Used for assets whose animations are bespoke rather than retargeted (animated props, standalone creatures) or whose textures remain embedded.
- `catalogs/` _(runtime under `www/catalogs/`)_ — hand-editable JSON catalogs (e.g. `units.json`, `outfits.json`, `hair.json`, `appearances.json`) defining base unit archetypes, overlay/texture/hair mappings, named `baseTints` presets, and saved appearances.
- `maps/` _(runtime under `www/maps/`)_ — hand-editable JSON prop catalogs and `MapDef` files shared by the browser client and Node shard.
- `scratch/` _(offline under `assets/scratch/`)_ — unsplit imports and reference art.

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
- **Editor (`ts/editor`):** Browser authoring/dev workspace served by the dev server (Sandbox, Map Editor at `/editor`, Unit Editor at `/units`), sharing `MapRenderer` and `TacticalWorld` from `client` and `lib`. Supports both local JSON import/export and `/dev/*` save endpoints for maps and appearances, with tools for prop placement, heightfield sculpting, and live path/LOS testing.
