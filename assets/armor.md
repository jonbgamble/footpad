# Armor Authoring & Skinned Overlay Pipeline

Step-by-step guide for building, texturing, rigging, integrating, and verifying **skinned armor overlays** for Footpad's base characters (starting with the female **Rogue Leather** prototype). See [README.md](README.md) for directory layout and naming, [models.md](models.md) for base rigs, and [outfits.md](outfits.md) for dye/slot principles.

---

## 1. Armor set decisions (for this proof of concept)

Armor sets are exported as **standalone skinned `.glb` overlays** that omit the base body mesh and carry only the armor geometry + matching Mixamo armature:

- **Why:** The base body (`unit.human-female.mesh.glb`) stays intact, so armor sets can be swapped independently via the paper doll and later split into modular skinned slots (torso, pauldrons, bracers, trousers, boots) without re-exporting full body permutations.
- **Per-archetype authoring:** Author armor specifically for each target body archetype (e.g. `unit.rogue-leather-f.mesh.glb`). Even when male and female base mannequins share topology, differing anatomy and design intent (fitted/stylized silhouettes vs. broad musculature) mean most sets should be built per archetype rather than auto-fitted across sexes.
- **Runtime sync:** `RigLibrary.instantiate(unitId, characterUrl, clipUrls, overlayUrls)` instantiates each overlay alongside the base body and retargets the **same shared `Animation` keyframe buffers** onto matching `mixamorig:*` nodes via `retargetClipInto`. Base and overlay deform in lockstep with zero extra keyframe memory and zero bind-pose mismatches.

---

## 2. Inspecting the Base Rig Before Modeling

Always inspect the target canonical `.blend` first so geometry and offsets anchor to real bone landmarks instead of hardcoded guesses:

```sh
node assets/bin/convert-asset.mjs assets/mesh/unit.human-female.mesh.blend --inspect
```

Key measurements for `assets/mesh/unit.human-female.mesh.blend` (`human-f`, 3,572 verts / 7,100 tris, 65 Mixamo bones, 52 vertex groups):

- **Blender space:** Z-up, meters, identity transforms, **feet at `Z = 0`**, **facing `-Y`**, arms out along `±X` (`+X` = character's left). glTF export (`export_yup=True`) converts this to Y-up, `+Z` forward.
- **Bounds:** `X ∈ [-0.84, +0.84] m`, `Y ∈ [-0.21, +0.09] m`, `Z ∈ [0, 1.753] m`.
- **Landmark heights (`Z`):** `Hips` `0.994 m`, `Spine` `1.087 m`, `Spine1` `1.195 m`, `Spine2` `1.319 m`, `Neck` `1.459 m`, `Head` `1.548 m`, `LeftLeg` (knee) `0.492 m`, `LeftFoot` (ankle) `0.081 m`.

---

## 3. Reproducible Python Generation (`assets/bin/generate-rogue-armor.py`)

The Rogue Leather set is generated headlessly by Blender Python (`~/bin/blender`, Blender 5.3+):

```sh
blender --background --python assets/bin/generate-rogue-armor.py -- --render-dir /tmp/footpad-armor-renders
```

It produces:

- Editable source blend: `assets/mesh/unit.rogue-leather-f.mesh.blend` (keeps base body for editing/rendering).
- Runtime overlay mesh: `www/mesh/unit.rogue-leather-f.mesh.glb` (armature + armor parts only, no embedded images).
- Procedural albedo textures: `www/tex/unit.rogue-leather-*.tex.webp` (7 × 512×512 `.webp`).

### Two Complementary Geometry Techniques

1. **Anatomical body-shell extraction (`extract_body_shell`):** Used for form-fitting garments (trousers, striped sleeves, corset bodice, shoulder yoke, bracers, knee cops, boots).
   - Duplicate the base body mesh, delete polygons outside a landmark predicate, optionally deform (e.g. slight upper-arm sleeve puff or flared bracer rim), inflate along smooth vertex normals (`0.008–0.018 m` clearance), apply light Laplacian smoothing, assign deterministic UVs, and solidify outward (`0.004–0.009 m`).
   - Preserves the base mesh's exact Mixamo vertex groups automatically.
2. **Parametric + BVH-raycast hardware (`make_bvh`, `raycast_front`, `raycast_radial`):** Used for rigid/layered silhouette pieces and crisp details that must never look jagged along body triangles:
   - Hourglass tan corset front panel (raycast grid with outward solidify).
   - Brass grommets and criss-cross lacing cords (raycast cleanly outside the solidified front panel).
   - High flared stand-up collar (open front V wrapping back/sides of the neck).
   - 3-lame overlapping riveted pauldrons (curved arches anchored to `mixamorig:LeftArm` / `RightArm`).
   - Waist straps, heavy hip belt, diagonal studded hip strap (no scabbards), buckles, and scalloped studded boot cuffs.
   - Weights are copied from `human-f` via `DATA_TRANSFER` (`VGROUP_WEIGHTS`, `POLYINTERP_NEAREST`).

### Pitfalls Learned During Iteration

- **Modifier ordering:** Always remove any existing `Armature` modifier **before** applying `Solidify`, then re-attach `Armature` afterward. Applying `Solidify` below `Armature` produces Blender warnings and can distort rest-pose thickness.
- **Lacing/hardware clearance:** When raycasting against the *base body* BVH (`human-f`), add the underlying shell's `offset + solidify` thickness plus ~`0.002–0.004 m` margin so grommets, laces, and buckles sit cleanly above curved surfaces (especially over the bust and upper sternum).
- **Floating collar buckles:** Anchor the chest/collar buckle onto a real leather closure strap (`armor_collar_strap`) bridging the front yoke opening (`z_spine2 + 0.088`), not onto bare shirt geometry where `raycast_front` leaves the buckle floating.
- **Per-region BVH filtering (cross-leg & arm hits):** Never raycast radial straps or boot cuffs against the full-body BVH. A ray from `leg_ctr + dir * 0.65` on the inner calf shoots straight through the gap and hits the opposite leg, tying the knees together with a leather band. Build a filtered `torso_bvh` (`abs(c.x) < 0.22`) for waist/hip belts and a per-leg `leg_bvh` (`c.x * side_sign > 0.0`) with a short `start_r=0.14` for boot cuffs.
- **Shell layering & sleeve UVs:** Keep base under-layers tight (`armor_sleeves` `offset=0.007 + solidify=0.003`, with a small elbow-bend lift) so outer leather (`armor_corset`, `armor_shoulder_yoke`, `armor_pauldrons`) never sinks underneath and flexed inner elbows don't poke through. Because Mixamo T-pose arms extend along `±X`, map sleeve UVs with `u = abs(v.x)` along the arm and `w = atan2(y, z)` around the circumference rather than vertical `Z` coordinates.
- **Floor grounding:** Clamp every armor vertex with `z < 0.0` back to `0.0` after inflating/solidifying boot shells.
- **Blender 5.3 deprecation:** Omit `mat.use_nodes = True` and `world.use_nodes = True` (new materials/worlds already have node trees).

---

## 4. Procedural Textures (Baked Default Colors)

For this first set, textures use baked default colors rather than neutral dye masks (generated via `numpy` fBm noise + weave patterns and saved directly through Blender's `WEBP` exporter at quality 90):

| Material slot | Output file | Role |
| --- | --- | --- |
| `rogue_leather_tan` | `www/tex/unit.rogue-leather-tan.tex.webp` | Pauldrons, collar, yoke, corset panel, knee cops, diagonal hip strap, boot cuffs |
| `rogue_leather_dark` | `www/tex/unit.rogue-leather-dark.tex.webp` | Full gauntlets, waist straps, hip belt, boots |
| `rogue_corset` | `www/tex/unit.rogue-leather-corset.tex.webp` | Woven dark charcoal corset bodice |
| `rogue_sleeve` | `www/tex/unit.rogue-leather-sleeve.tex.webp` | Uniform lighter charcoal woven linen shirt/sleeves |
| `rogue_trousers` | `www/tex/unit.rogue-leather-trousers.tex.webp` | Slate-charcoal ribbed trousers |
| `rogue_metal` | `www/tex/unit.rogue-leather-metal.tex.webp` | Brushed steel rivets, buckles, grommets |
| `rogue_lace` | `www/tex/unit.rogue-leather-lace.tex.webp` | Warm golden-brown corset lacing |

**Value tip:** Very dark albedo values (`< 0.10`) crush to flat black under Babylon's tactical and portrait lighting. Lifting dark leather/charcoal lows to ~`0.13–0.19` and highs to ~`0.27–0.36` preserves visible weave and worn leather grain.

---

## 5. Runtime Integration & Paper Doll Wiring

1. **Overlay support in `ts/client/src/rig.ts`:**
   - `RigLibrary.instantiate` accepts optional `overlayUrls: readonly string[] = []`.
   - Each overlay container is cached once per scene, instantiated under the actor's `root`, animated with the same `AnimationGroup`s via `retargetClipInto`, and included in `rig.meshes` for material/texture overrides and disposal.
2. **Catalog & appearance schema in `ts/client/src/appearance.ts`:**
   - `OutfitAsset` carries optional `overlays?: string[]` alongside `mesh` and `textures`.
   - Because `createAppearanceActorFactory` swaps outfits/overlays dynamically on `setAppearance`, the exact same unit renders identically in tactical combat and safehouse/portrait views.
3. **Sandbox registration:**
   - `ts/client/src/appearance.jig.ts` registers `'rogue-leather'` for `'human-f'` (defaulting female units to it) with all 7 `.webp` texture overrides.
   - `ts/editor/src/sandbox/wardrobe.jig.ts` adds a live `Base Body` / `Rogue Leather` outfit toggle button row.

---

## 6. Verification Checklist

1. **Headless Blender multi-angle pass:** Run with `--render-dir /tmp/footpad-armor-renders` and inspect `female-front.png`, `female-portrait.png`, `female-threequarter.png`, and `female-back.png` for silhouette, clipping, floating buckles/laces, and texture contrast.
2. **Build watch log:** Check `ts/.build/build/dev.log` to confirm `tsc`, `esbuild`, asset hashing, and `www/manifest.json` succeed with zero errors.
3. **Headless Chrome live sandbox pass:** Load the running dev server with `playwright-core` (`/usr/bin/google-chrome`, SwiftShader WebGL), verify zero console/network errors, and inspect both tactical distance and zoomed close-up screenshots while the unit animates in `nervousIdle`.
4. **Animation check:** Confirm pauldrons, collar, waist belt, knee cops, and boot cuffs follow the Mixamo skeleton cleanly during both idle and walk cycles.

---

## 7. Next Polish / Future Set Improvements

- **Polycount reduction (done):** Hidden inner faces were stripped from tight shells (`trousers`, `sleeves`, `corset`, `shoulder_yoke`, `bracers`, `kneeguards`, `boots`, and `add_fitted_strap`), and `add_rivet` now emits 6-sided outward-facing stud caps (6 tris instead of 20). That dropped `unit.rogue-leather-f.mesh.glb` from **19.9k tris / 677 KB** to **11.1k tris / 429 KB** with no visible change. Thickness/rims remain on pieces with exposed edges (`collar`, `pauldrons`, `corset_panel`, `collar_strap`, `boot_cuffs`).
- **Per-body folder layout:** Follow the body-folder convention in [README.md](README.md) when adding more body archetypes (`mesh/unit.<species-variant>/`) so overlays stay grouped with the body they were raycast against.
- **Modular slots:** Split the single overlay `.glb` into independent skinned slot files (e.g. `chest`, `pauldrons`, `bracers`, `legs`, `boots`) once inventory UI consumes per-slot armor items.
- **Optional dye support:** Move base textures to neutral grayscale or add RGB dye masks per [outfits.md](outfits.md) when faction/player tinting is needed for armor.
- **Normal/roughness maps:** Add procedural bump/normal and roughness `.webp` maps for stitched leather seams, fabric weave depth, and brushed steel highlights in close-up portraits.
