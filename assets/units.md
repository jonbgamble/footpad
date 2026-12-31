# Units & Base Models

Conventions for base character and creature models in Footpad. See the other markdowns in `assets/` for directory layout, outfit overlays, and conversion CLI flags.

## 1. Runtime Contract

- **Orientation & scale:** Meters, Y-up, +Z forward, feet grounded at `Y = 0` (`Z = 0` in Blender before Y-up glTF export), in rest pose (T-pose for humanoids).
- **Polycount:** ~6k–12k triangles for hero/humanoid base models; scale down for small creatures as appropriate.
- **Materials & textures:** Strip baked image nodes from runtime `.glb`s while preserving semantic material slot names; assign `.webp` textures at runtime (`invertY = false` for glTF UVs).
- **Retargeting:** `RigLibrary` retargets rotations on non-root bones by bone name and scales `Hips` translation by `targetHips.y / sourceHips.y`. Models sharing a skeleton family share one animation library.

## 2. Humanoid Base Models (MPFB2 → Mixamo)

Always derive humanoid skeletons from Mixamo's auto-rigger (or transfer weights from an already Mixamo-rigged canonical `.blend`). Mixamo clips store absolute local bone quaternions, so hand-rolled rest poses cause hunched necks and twisted shoulders.

1. **Generate T-pose `.obj`s:** Edit `SPECS` in `assets/bin/generate-base-humans.py` and run `blender --background --python assets/bin/generate-base-humans.py` to emit decimated T-pose `.obj`s (eyes/brows + named material slots) into `assets/scratch/`.
2. **Auto-rig at Mixamo:** Upload each `.obj` to Mixamo, download **FBX Binary** in **T-Pose**, and save the `.fbx` under `assets/mesh/unit.<species-variant>/`.
3. **Normalize & export:** Clear the 2-frame T-pose action, scale 100× back to meters (Mixamo treats unitless `.obj`s as centimeters), ground at `Z = 0`, restore named material slots (`body`, `sclera`, `iris`, `pupil`, `brows`) from the source `.obj`, save `assets/mesh/unit.<species-variant>/unit.<species-variant>.mesh.blend`, and export `www/mesh/unit.<species-variant>/unit.<species-variant>.mesh.glb`.

Differentiate distinct body types by species/variant name (e.g. `unit.human-female`, `unit.human-female-thin`, `unit.human-male`) rather than numeric suffixes.

## 3. Non-Humanoid / Creature Units

_(Placeholder — creature authoring workflow not yet defined.)_

- Register each creature as its own `archetype` with its own rig and animation clip set (`unit.<skeleton-action>.anim.glb` under `anim/`, or a consolidated bundle under `bundles/`).
- **Root translation note:** `RigLibrary` currently retargets `position` keyframes only on bones named `Hips` (or `*:Hips`). Creatures without a `Hips` bone receive rotations only until `rig.ts` is extended.

## 4. Head, Hair, Brows, Lashes & Face Details

_(Placeholder — head/hair authoring workflow not yet finalized.)_

- **Base body stays whole:** Keep body and head as one continuous mesh to avoid neck-seam shading/animation cracks.
- **Hair, brows, lashes:** Author as separate meshes attached to `mixamorig:Head` under `mesh/shared/` (or inside the body folder if facial geometry differs per archetype).
- **Lips & makeup:** Paint/composite onto MPFB2's canonical `body` UV map (or use a tinted alpha decal) rather than floating mesh strips.
