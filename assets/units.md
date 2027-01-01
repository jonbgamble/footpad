# Units & Base Models

Conventions for base character and creature models in Footpad. See the other markdowns in `assets/` for directory layout, outfit overlays, and conversion CLI flags.

## 1. Runtime Contract

- **Orientation & scale:** Meters, Y-up, +Z forward, feet grounded at `Y = 0` (`Z = 0` in Blender before Y-up glTF export), in rest pose (T-pose for humanoids).
- **Polycount:** ~6k–12k triangles for hero/humanoid base models; scale down for small creatures as appropriate.
- **Materials & textures:** Strip baked image nodes from runtime `.glb`s while preserving semantic material slot names; assign `.webp` textures at runtime (`invertY = false` for glTF UVs).
- **Retargeting:** `RigLibrary` loads clips with autoplay disabled so `targetHips.y / sourceHips.y` uses rest heights. Non-root rotations match by bone name. Mixamo ankle axes vary between rigs, so foot keys also receive the source-to-target rest rotation difference. Toe keys compensate for the corrected parent. This levels the standing soles but does not enforce ground contact during push-off.

## 2. Humanoid Base Models (MPFB2 → Mixamo)

Always derive humanoid skeletons from Mixamo's auto-rigger (or transfer weights from an already Mixamo-rigged canonical `.blend`). Mixamo clips store absolute local bone quaternions, so hand-rolled rest poses cause hunched necks and twisted shoulders.

1. **Generate T-pose `.obj`s:** Edit `SPECS` in `assets/bin/generate-base-humans.py` and run `blender --background --python assets/bin/generate-base-humans.py` to emit decimated T-pose `.obj`s (eyes/brows + named material slots) into `assets/scratch/`.
2. **Auto-rig at Mixamo:** Upload each `.obj` to Mixamo, download **FBX Binary** in **T-Pose**, and save the `.fbx` under `assets/mesh/unit.<species-variant>/`.
3. **Normalize & export:** Clear the 2-frame T-pose action, scale 100× back to meters (Mixamo treats unitless `.obj`s as centimeters), ground at `Z = 0`, restore named material slots (`body`, `sclera`, `iris`, `pupil`, `brows`) from the source `.obj`, save `assets/mesh/unit.<species-variant>/unit.<species-variant>.mesh.blend`, and export `www/mesh/unit.<species-variant>/unit.<species-variant>.mesh.glb`.

Differentiate distinct body types by species/variant name (e.g. `unit.human-female`, `unit.human-female-thin`, `unit.human-male`) rather than numeric suffixes.

### Same-rig experiment: `human-female-athletic`

The [athletic build](bin/README.md#rebuilding-the-athletic-variant) morphs the rigged female body rather than independently rigging an MPFB export. The first trial held joint positions fixed to isolate garment fit. The second narrowed the shoulders.

- **Why not copy weights by index?** Two independent MPFB exports both had 3,572 vertices and 7,100 triangles, but their first indexed triangle already differed. Decimation changes correspondence. Sample the two grounded T-poses before decimation and require matching indexed faces.
- **What moves?** The target changes MPFB muscle, proportions, cup size and firmness. Macros alone narrowed the waist by only about 3%, so the target also uses smooth waist, hip and upper-torso adjustments. Interpolate the paired displacements from the eight nearest reference vertices with inverse-square weights, fading out toward the neck, forearms and knees. Apply them to the canonical rigged vertices, not the skeleton.
- **What changed in the test?** Approximate full widths in horizontal bands (within 2.4 cm of the stated height) changed from 24.2 to 21.3 cm at 1.12 m and 34.7 to 37.2 cm at 0.93 m. These are widths, not circumferences. Both trials retain vertex weights, indexed faces and UVs.
- **Shoulder width:** The upper-arm pivots moved from 37.3 to 31.3 cm apart. Translate each arm and its descendants inward 3 cm, blending the mesh change into the upper torso. Snapshot all endpoints before editing: Blender propagates edits through connected joints. Shorten the clavicles along their original axes, keeping the upper arms parented but disconnected so all 65 rest rotations and the arm lengths survive. Shared rotations do not preserve hand contact: in `nervousIdle` the hands now sink into the waist. Correct that pose with a contact adjustment, not by changing the shared rest axes.

This assumes aligned bodies in the same units and pose, with joints still inside the corresponding anatomy. Matching topology alone does not establish that. A different limb length, shoulder span or stance needs a separate rig evaluation. Nearby but unrelated surfaces (inner thighs, arm against torso) can mix under nearest-neighbor interpolation. Check the [garment controls](outfits.md#fit-checks-for-same-rig-variants) before accepting a new shape.

## 3. Non-Humanoid / Creature Units

_(Placeholder — creature authoring workflow not yet defined.)_

- Register each creature as its own `archetype` with its own rig and animation clip set (`unit.<skeleton-action>.anim.glb` under `anim/`, or a consolidated bundle under `bundles/`).
- **Root translation note:** `RigLibrary` currently retargets `position` keyframes only on bones named `Hips` (or `*:Hips`). Creatures without a `Hips` bone receive rotations only until `rig.ts` is extended.

## 4. Head, Hair, Brows, Lashes & Face Details

After regenerating a rigged body, run `blender -b --python-exit-code 1 -P assets/bin/generate-faces.py`. This final export replaces the temporary eye and brow geometry, adds blink and gaze targets and paints the lips and surrounding skin on the continuous body UVs. The landmarks are specific to the current heads. Check them in the Unit Editor's portrait view after changing proportions.

For hair, extract the `hair/` directories from the CC0 [Hair 01](https://static.makehumancommunity.org/assets/assetpacks/hair01.html) and [system assets](https://static.makehumancommunity.org/assets/assetpacks/makehuman_system_assets.html) packs into one directory. Run `blender -b --python-exit-code 1 -P assets/bin/generate-hair.py -- /path/to/extracted/hair` with MPFB and ImageMagick available. This rebuilds the hair catalog from all proxies in that directory. The female variants share a fit. Hair currently uses head-only weights, so long styles can intersect shoulders during motion unless given extra bone chains wired via `springChains` in `hair.json` (colliding against per-archetype `springColliders` in `units.json`; see [Outfits](outfits.md#1-architecture)). Check scalp coverage and alpha cutouts from several angles.
