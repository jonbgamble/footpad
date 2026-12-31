# Base Models & Rigging Guide

Workflow for creating, rigging, and normalizing base character and creature models for Footpad. See [README.md](README.md) for asset directory layout, body-folder grouping, and `<kind>.<descriptor>.<splits>.<ext>` naming, [outfits.md](outfits.md) for dressing humanoid models, [armor.md](armor.md) for skinned armor overlays, and [bin/README.md](bin/README.md) for asset CLI flags.

---

## 1. Runtime Contract

- **Orientation & scale:** Every runtime `.glb` must be **meters, Y-up, +Z forward, feet grounded at `Y = 0`** (`Z = 0` in Blender before Y-up glTF export), in rest pose (T-pose for humanoids).
- **Polycount target:** **~6k–12k triangles** for hero/humanoid models (readable in safehouse 3D portraits, light on the tactical board). Scale down for small creatures/props as appropriate.
- **Clean material slots, external textures:** Strip baked image nodes from `.glb`s while preserving semantic material slot names; assign `.webp` textures at runtime (`invertY = false` for glTF UVs).
- **Shared animation retargeting:** `RigLibrary` retargets rotations on non-root bones by bone name and scales `Hips` translation by `targetHips.y / sourceHips.y`. Models sharing a skeleton family (e.g. Mixamo humanoids) share one animation library; non-humanoid creatures (quadrupeds, etc.) use their own rig/clip set under the same `RigLibrary` seam.

---

## 2. Humanoid Base Models (MPFB2 → Mixamo)

Never hand-roll Mixamo rest poses—Mixamo clips store absolute local bone quaternions, so small rest-pose or roll mismatches cause hunched necks and twisted shoulders. Always derive humanoid skeletons from Mixamo's auto-rigger (or transfer weights from an already Mixamo-rigged canonical `.blend` in `assets/mesh/`).

1. **Generate unrigged T-pose `.obj`s:** Adjust MPFB2 phenotype params (`SPECS`) in `assets/bin/generate-base-humans.py` and run `blender --background --python assets/bin/generate-base-humans.py` to emit decimated T-pose `.obj`s (with eyes/brows and named material slots) into `assets/inbox/`.
2. **Auto-rig at Mixamo:** Upload each `.obj` to Mixamo's auto-rigger, download **FBX Binary** in **T-Pose**, and save the rigged `.fbx`s in `assets/mesh/`.
3. **Reimport to canonical `.blend` + runtime `.glb`:** Import the Mixamo `.fbx` in Blender, clear its 2-frame T-pose action, scale 100× back to meters (Mixamo treats unitless `.obj` uploads as centimeters, returning ~0.018 m meshes) and ground at `Z = 0` in Blender, restore named material slots (`body`, `sclera`, `iris`, `pupil`, `brows`) from the source `.obj`, save `assets/mesh/unit.<species-variant>/unit.<species-variant>.mesh.blend` (e.g. `unit.human-female-v1/unit.human-female.mesh.blend`), and export the matching runtime `.glb` under `www/mesh/` (or split via `assets/bin/convert-asset.mjs`).

---

## 3. Non-Humanoid / Creature Models

Non-humanoid models follow the same layout and naming convention (`assets/README.md`): single-split files under `mesh/`, `anim/`, and `tex/` (`unit.<subject>.mesh.glb`, `unit.<skeleton-action>.anim.glb`), or consolidated bundles under `bundles/` (`unit.<subject>.mesh-anim-tex.glb`):

- Normalize transforms to **1:1 meters, Y-up, +Z forward, grounded at `Y = 0`** (`Z = 0` in Blender) before exporting.
- Export mesh-only `.glb`s and rig-only animation `.glb`s via `assets/bin/convert-asset.mjs`.
- **Root translation caveat:** `RigLibrary` currently retargets `position` keyframes only on bones named `Hips` (or `*:Hips`); creatures without a `Hips` bone receive rotation keyframes only unless their root bone is named `Hips` or `rig.ts` is extended.
- Register the creature as its own `archetype` in `AppearanceCatalog` pointing to its own animation clips and optional bone sockets.
