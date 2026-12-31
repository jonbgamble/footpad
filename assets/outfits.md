# Outfit Authoring & Deployment Guide

Workflow for creating and deploying distinct outfits onto humanoid base models. See [README.md](README.md) for asset layout and naming conventions, [models.md](models.md) for base model/rig conventions, [armor.md](armor.md) for the skinned overlay generator pipeline, and [bin/README.md](bin/README.md) for asset CLI flags.

---

## 1. Core Principles

- **Skinned overlays over base bodies (preferred):** Export outfits as standalone skinned `.glb` overlays (armor/clothing + Mixamo armature, omitting the base body) so base bodies stay intact and outfits can later split into modular skinned slots (torso, pauldrons, gauntlets, trousers, boots). Full per-archetype body+clothing `.glb` sets also work when needed. Pair both with rigid bone-socket gear (`helm`, `weapon`, `offhand`).
- **Real geometry & UV textures only:** Never fake clothing by assigning materials to body polygons—decimation turns face boundaries into jagged hems. Use real 3D clothing geometry and/or UV-mapped `.webp` textures.
- **Derive rigging, never hand-roll it:** Transfer weights directly from our Mixamo-rigged base mannequins in `assets/mesh/`, or run unrigged external meshes through Mixamo's auto-rigger (see `models.md`).

---

## 2. Designing for Multi-Dye Support

To support one or more independent dye colors per outfit without re-authoring meshes or baking texture permutations:

1. **Semantic material slots (primary approach):** Split dyeable regions into clean, consistently named material slots on the mesh—for example `body`, `dye_primary`, `dye_secondary`, `leather`, `metal`.
   - Keep dyeable slots' base color (or albedo `.webp` texture) **neutral white / grayscale** so multiplying a hex dye color in `UnitAppearance.tints` produces accurate hues without muddying.
   - `appearance.ts` reads two key types from `UnitAppearance.tints`: `tints[materialName]` tints a specific material slot on the outfit mesh, while `tints[gearSlot]` (e.g. `tints.helm`) tints all materials on that rigid bone-socket attachment. Avoid naming an outfit material the same as a `GearSlot`.
2. **RGB channel mask (optional future upgrade):** If an outfit uses a single combined texture atlas (e.g. from an AI image-to-3D tool), pair its albedo `.webp` with a small RGB dye mask (`R` = primary, `G` = secondary, `B` = trim) and composite/tint at runtime—same `UnitAppearance.tints` data model, no protocol change.

---

## 3. Step-by-Step Outfit Pipeline

### Step 1 — Author or Source the Outfit Mesh

Two low-friction paths, both producing a T-pose mesh at ~6k–12k tris:

- **Path A (Blender over canonical mannequin):** Start from the Mixamo-rigged base `.blend` in `assets/mesh/`. Model or kitbash clothing over the body, delete hidden body faces underneath opaque garments to prevent clipping, assign semantic material slots, and unwrap UVs cleanly.
- **Path B (2D inspiration → AI image-to-3D):** Drop reference art into `assets/inbox/`, generate a T-pose `.glb` (Tripo3D / Meshy / Rodin / Hunyuan3D), decimate to ~6k–12k tris in Blender, and clean up material slots.

Keep the editable source in `assets/mesh/` (or `assets/inbox/` while iterating).

### Step 2 — Rig to the Canonical Mixamo Skeleton

- **Path A (over canonical `.blend`):** Transfer vertex weights from the base body mesh to the clothing mesh in Blender (`Data Transfer` modifier → nearest face interpolated vertex groups) and parent to the existing Mixamo armature.
- **Path B (external/AI-generated):** Export an unrigged T-pose `.obj`/`.fbx`, auto-rig at Mixamo (download **FBX Binary**, **T-Pose**), and re-normalize scale/grounding per `models.md`.

### Step 3 — Normalize & Split Into `www/`

Run `assets/bin/convert-asset.mjs` following `assets/README.md` (`<kind>.<descriptor>.<splits>.<ext>`, general → specific descriptors) to normalize to 1:1 meters, extract textures to `www/tex/unit.<outfit-slot>.tex.webp`, strip baked image nodes while preserving named material slots, and write the mesh under the target body folder (`www/mesh/unit.<species-variant>/unit.<outfit>.mesh.glb`).

### Step 4 — Register & Verify in the Engine

1. Add the outfit entry to the `AppearanceCatalog` (`outfits[id].byArchetype[archetype]` with its base `mesh`, optional `overlays` array of skinned overlay `.glb`s, and optional per-material `textures` map).
2. Add any companion rigid props (helms, hats, weapons) under `gear[id]` targeting a `mixamorig:*` bone socket with per-archetype offset/scale if needed.
3. Verify in the browser (and headless Chrome):
   - Swap outfits live on each supported archetype.
   - Walk and idle each unit to confirm clean shoulder/hip/knee deformation and zero body-through-cloth clipping.
   - Apply multiple dye swatches to confirm each dye channel tints cleanly without shifting skin or metal materials.
