# Asset Pipeline

Offline source assets and conversion scripts under `assets/` that produce client-ready [glTF 2.0](https://registry.khronos.org/glTF/specs/2.0/glTF-2.0.html) (`.glb`) and `.webp` outputs under `www/`.

## Layout, Naming & 3-Way Split

Follow [../README.md](../README.md) for folder layout and `<kind>.<descriptor>.<splits>.<ext>` naming with **general → specific** descriptors (for example `unit.human-female.mesh.glb` for specific character meshes, `unit.humanoid-walk.anim.glb` for shared retargetable animations, `prop.oak-tree-bark.tex.webp` for extracted textures, and `prop.windmill.mesh-anim.glb` under `bundles/`). Unsplit multi-part sources and reference images live in `assets/scratch/`.

## Prerequisites

- **Blender** on `PATH` (e.g. `~/bin/blender`)
- **MPFB2** Blender extension (required only by `generate-base-humans.py`)
- Node.js (runs `convert-asset.mjs`, zero extra npm deps)

## Scripts

- `convert-asset.mjs` (wraps `blender-asset.py`) — inspect assets, normalize/split meshes and rig-only animations into `www/`, extract `.webp` textures, and generate bone-colored UV templates.
- `generate-base-humans.py` — generate unrigged T-pose humanoid base `.obj`s via MPFB2 into `assets/scratch/` for Mixamo auto-rigging.
- `outfit_lib.py` — shared headless-Blender helpers for skinned outfit generators (neutral grayscale swatches, BVH queries, body-shell extraction, weight transfer, hardware builders, glTF export, verification renders).
- `generate-scout-corset.py` — generate the `scout-corset` skinned overlay for `unit.human-female` (`blender --background --python assets/bin/generate-scout-corset.py [-- --render-dir /tmp/out]`).
- `generate-plate-cuirass.py` — run `blender --background --python assets/bin/generate-plate-cuirass.py` for `plate-cuirass` with leather sleeves. Append `-- --pauldron` for `plate-cuirass-pauldrons`. The Blender source keeps separate armor parts; the runtime overlay combines them by material.
- `generate-faces.py` — replace temporary eye/brow geometry, add blink/gaze targets, and paint lips onto canonical body UVs after regenerating a rigged body.
- `generate-hair.py` — rebuild the hair catalog and hair meshes from extracted MakeHuman/MPFB hair proxies (requires MPFB and ImageMagick).

## Rebuilding the Athletic Variant

Run from the repository root with the canonical rigged female source and shared swatches in place. The first command uses MPFB2 and writes a rigged variant directly; no new Mixamo upload is needed. Rebuild all three overlays after changing the shape.

```sh
blender -b --python-exit-code 1 -P assets/bin/generate-base-humans.py -- --archetype human-female-athletic
blender -b --python-exit-code 1 -P assets/bin/generate-scout-corset.py -- --archetype human-female-athletic
blender -b --python-exit-code 1 -P assets/bin/generate-plate-cuirass.py -- --archetype human-female-athletic
blender -b --python-exit-code 1 -P assets/bin/generate-plate-cuirass.py -- --archetype human-female-athletic --pauldron
```

These commands write only to the athletic body folders. Without `--archetype`, the base generator still exports the original two unrigged OBJs and the outfit generators target the original female body. The default outfit builds can rewrite shared textures. See [body assumptions](../units.md#same-rig-experiment-human-female-athletic) and [fit checks](../outfits.md#fit-checks-for-same-rig-variants).

## Exporting from Mixamo

Download from [Mixamo](https://www.mixamo.com/) with:

- **Format:** `FBX Binary (.fbx)`
- **In Place:** **Checked** (runtime drives unit translation; root motion otherwise drifts off-position)
- **FPS:** `30`, **Keyframe Reduction:** `none`
- **Skin:** `With Skin` for character/outfit meshes; `Without Skin` for additional animation clips.

## Usage

Run from anywhere (outputs write into `www/`):

```sh
node assets/bin/convert-asset.mjs <input> --inspect
node assets/bin/convert-asset.mjs <input> --mesh [name] [--anim [name]]
node assets/bin/convert-asset.mjs <input> --anim [name]
node assets/bin/convert-asset.mjs <input> --uv-template [out.svg]
```

Flags:

- `--inspect` — print mesh stats (verts/tris/meter bounds/UVs/materials), armature bones & Hips height, images, and actions.
- `--mesh <name>` (alias `--character`) — strips animations, resets to rest pose, applies scale/rotation to 1:1 meters, extracts images to `www/tex/*.webp`, strips baked image nodes, and writes `www/mesh/<name>.glb` (pass `<kind>.<descriptor>.mesh` as `<name>`, e.g. `unit.human-female.mesh`).
- `--anim <name>` — strips meshes/materials, normalizes armature scale (scaling bone location keyframes to meters), renames the action, and writes `www/anim/<name>.glb` (pass `<kind>.<descriptor>.anim` as `<name>`, e.g. `unit.humanoid-walk.anim`).
- `--uv-template <out.svg>` — writes a 1024×1024 UV wireframe SVG color-coded by dominant bone region (head = yellow, torso/arms = cyan, legs/feet = magenta).
- `--no-textures` — skip extracting embedded textures.
- `--embed-textures` — embed WebP textures inside the exported `.glb`.
- `--webp-quality <1-100>` — WebP quality (default `90`).

Omit an output name to use the input basename without its final extension. For example, `unit.something.anim.fbx --anim` writes `www/anim/unit.something.anim.glb`. A bare `--uv-template` writes `<basename>.svg` in the working directory.

## Runtime Integration

- **`ts/client/src/rig.ts` (`RigLibrary`)** caches each character and animation `.glb` once per scene via Babylon's `LoadAssetContainerAsync`, instantiates independent unit skeletons (`instantiateModelsToScene`), and retargets shared `AnimationGroup` clips by bone/node name while sharing keyframe buffers across units.
- **`ts/client/src/playback.ts` (`UnitActor` / `UnitActorFactory`)** is the rendering seam between tactical playback and character visuals.

## UVs, Textures & Modular Gear Strategy

Texture PNGs contain no layout metadata—each mesh vertex stores normalized UV coordinates `(u, v) ∈ [0, 1]²` (`TEXCOORD_0` in glTF), and the GPU interpolates them across triangles to sample diffuse, normal, and specular maps in lockstep.

To avoid baking a texture permutation for every clothing/armor combination:

1. **Per-slot modular meshes (primary strategy):** Split characters into independent meshes (`head`, `torso`, `legs`, `boots`, `helm`, `cloak`, `weapon`) all skinned to the **same canonical skeleton** (or parented to bone nodes for rigid items). Each slot uses the full `[0, 1]²` UV space of its own texture; swapping gear swaps the slot's mesh/material with zero atlas regeneration and plays nicely with AI-generated pieces.
2. **Mask-based tinting (color/faction variants):** Pair a slot's base texture with an RGB channel mask (e.g. R = cloth, G = trim, B = leather) and tint in a shader or once on a `<canvas>` so one mesh/texture supports arbitrary dyes and faction liveries.
3. **Runtime atlas compositing (optional optimization):** If draw calls ever matter for painted-on body clothing, assign fixed UV quadrants on a shared body mesh and composite equipped slot PNGs onto a Babylon `DynamicTexture` at spawn.

## References

- [glTF 2.0 Specification (Khronos)](https://registry.khronos.org/glTF/specs/2.0/glTF-2.0.html)
- [Babylon.js glTF / GLB Loader (`@babylonjs/loaders`)](https://doc.babylonjs.com/features/featuresDeepDive/importers/glTF)
- [Babylon.js Asset Containers](https://doc.babylonjs.com/features/featuresDeepDive/importers/assetContainers)
- [Babylon.js Animation Groups](https://doc.babylonjs.com/features/featuresDeepDive/animation/groupAnimations)
- [Babylon.js Dynamic Textures](https://doc.babylonjs.com/features/featuresDeepDive/materials/using/dynamicTexture)
- [Open Asset Import Library (Assimp)](https://github.com/assimp/assimp)
- [Mixamo](https://www.mixamo.com/)
