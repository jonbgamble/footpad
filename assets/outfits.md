# Outfits & Skinned Overlays

Guide for authoring, texturing, rigging, and deploying wearable outfits and armor sets onto humanoid base models. See the other markdowns in `assets/` for directory layout, base rigs, and CLI flags.

## 1. Architecture

- **Skinned overlays:** Export outfits as standalone skinned `.glb`s containing only the clothing/armor geometry and matching Mixamo armature (omitting the base body). Store each overlay inside the folder of the base body it was built against (`mesh/unit.<species-variant>/`).
- **Shared animation:** `RigLibrary.instantiate(unitId, characterUrl, clipUrls, overlayUrls)` instantiates overlays alongside the base body and retargets the same shared `Animation` keyframe buffers onto matching `mixamorig:*` nodes via `retargetClipInto`.
- **Secondary motion (spring bones):** Non-Mixamo bone chains (cloaks, robes, tassels, long hair) are ignored by clip retargeting and can opt into Verlet-style damped secondary motion via `springChains` on `outfits.json` (`byArchetype[id]`) or `hair.json` entries, colliding against optional `springColliders` (bone-anchored spheres or capsules) defined per archetype in `units.json`. Chains reset automatically on `rest()`, `pose()`, and large teleports.
- **Body hide masks:** `byArchetype[id].hideMask` in `outfits.json` accepts a grayscale texture path under `tex/` (white = keep, black = hide) applied as an alpha-test opacity mask on the `body` material's canonical UV layout, letting covered skin be discarded without editing body geometry.
- **Per-body authoring:** Author outfits per target body archetype (e.g. `unit.human-female`, `unit.human-male`) rather than auto-fitting across sexes or wildly different builds. Rigid accessories (`helm`, `weapon`, `offhand`) live outside body folders under `mesh/shared/` and attach to `mixamorig:*` bone sockets.
- **Real geometry & UV textures:** Never fake clothing by assigning materials to body polygons.

## 2. Body Space & Geometry Conventions

- **Canonical Blender space:** Z-up, meters, feet at `Z = 0`, facing `-Y`, T-pose arms along `±X` (`+X` = character's left). glTF export (`export_yup=True`) converts to Y-up, `+Z` forward.
- **Shell extraction:** For form-fitting garments (trousers, sleeves, corset, gauntlets, boots), duplicate the base body mesh, delete faces outside bone-landmark bounds, inflate along vertex normals for clearance, smooth lightly, and assign deterministic UVs. This preserves the base mesh's Mixamo vertex groups automatically.
- **Rigid/layered pieces:** For crisp silhouette geometry (pauldrons, collars, front panels, belts, straps, buckles, rivets), build parametric meshes anchored to bone landmarks and raycast against a `BVHTree` of the base body, then transfer weights via `DATA_TRANSFER` (`VGROUP_WEIGHTS`, `POLYINTERP_NEAREST`).
- **Per-region BVH filtering:** When raycasting radial straps or cuffs, filter the BVH to the target region (torso-only for belts, single-leg for boot cuffs) so rays never catch arms or the opposite leg.
- **Keep shells single-sided:** Omit hidden inner walls on tight garments; keep `Solidify` thickness/rims only where edges are actually visible (collars, pauldrons, panels, straps, boot cuffs). Use low-poly outward-facing caps for rivets/studs rather than full spheres.
- **Sleeve UVs:** On T-pose arms extending along `±X`, map U along `abs(x)` and V around `atan2(y, z)`.
- **Grounding:** Clamp boot/sole vertices to `Z >= 0`.
- **Folded edges:** Extract past the intended hem, bisect the weighted shell at a joint-relative plane, then extrude the cut loop outward, along the limb and back inward. Check the dark torso band with arms raised in `nervousIdle`; a shoulder-width mask can leave notches under the arms.

## 3. Textures & Dye Support

- **Keep tileable textures shared:** Store procedural/tileable swatches (leather, cloth, metal) in top-level `www/tex/` rather than duplicating them per body folder.
- **Neutral grayscale + semantic slot names:** Always name outfit material slots generically in `camelCase` (e.g. `leatherPrimary`, `leatherSecondary`, `clothPrimary`, `clothSecondary`, `trousers`, `metal`, `lace`)—never by outfit name, class, or baked color, and never colliding with `GearSlot` names. Keep swatch `.webp` textures **neutral grayscale** in bright mid-high values (`~0.50–0.96`) so multiplying by a hex tint produces accurate hues without muddying.
- **Dye mapping & storage:** Dyes are stored as plain hex strings, not CSS:
  - **Runtime catalogs (`www/catalogs/units.json`, `www/catalogs/outfits.json`):** `units.json` defines base body archetypes (`label`, `mesh`, `defaultIdle`, `clips`, `sockets`). `outfits.json` defines each outfit's `label`, `baseTints`, and `byArchetype` (`overlays`, `textures`, optional `mesh` override and `baseTints` override).
  - **Named tint presets (`baseTints`):** Every outfit defines `"baseTints": { "default": { ... } }` and may add additional named presets for NPCs or quick cycling in the paper doll. Per-archetype `byArchetype[id].baseTints` overrides the outfit-level preset.
  - **Unit overrides (`UnitAppearance.baseTint`, `UnitAppearance.tints`):** `baseTint` selects a preset (defaulting to `'default'`), and `tints` stores only per-slot overrides (`tints[materialName]`, or `tints[gearSlot]` for rigid bone-socket attachments). Effective tints merge as `{ ...specBase, ...assetBase, ...(hair default), ...appearance.tints }` so switching outfits or presets falls back cleanly.
  - **Unlocked/known dyes:** Track available dye palettes in player/safehouse state (separate from `UnitAppearance`).
- **Dark-tint floor:** When choosing default or dye hex tints for dark leather/charcoal, avoid values darker than ~`#383432` so surfaces don't crush to flat black under runtime lighting.

## 4. Pipeline Steps

1. **Inspect the target base `.blend`:** Run `node assets/bin/convert-asset.mjs <base.blend> --inspect` to confirm bone heights, bounds, and material slots.
2. **Generate or author the overlay:**
   - **Procedural Blender Python (current path):** Anchor geometry to bone landmarks and BVH queries against the target `.blend` (see `assets/bin/generate-scout-corset.py`). Re-run against any updated body mesh.
   - **Manual/external T-pose mesh:** Model over the canonical `.blend` and transfer weights, or auto-rig unrigged external meshes via Mixamo (**FBX Binary**, **T-Pose**) and re-normalize.
3. **Export:** Save the editable `.blend` and export the overlay `.glb` (armature + outfit parts only, `export_skins=True`, `export_image_format="NONE"`) into `assets/mesh/unit.<species-variant>/` and `www/mesh/unit.<species-variant>/`.
4. **Register in `www/catalogs/outfits.json`:** Add the outfit entry with its `label`, `baseTints.default`, and `byArchetype[archetype]` (`overlays` array and per-material `textures` map under `tex/`). Base mesh paths live in `www/catalogs/units.json`.
5. **Verify:** Check multi-angle Blender renders and live headless Chrome sandbox views (tactical + close-up) during idle and walk cycles for clipping, floating hardware, elbow/knee deformation, and texture readability.

### Fit checks for same-rig variants

For the [athletic experiment](units.md#same-rig-experiment-human-female-athletic), compare three cases at the same camera and clip frame: the original outfit on the original body, a direct generator run against the new body, and the fitted result. A clean export does not establish fit.

| Geometry                                | Direct run on the athletic body                                                                         | Fitting rule                                                                                                                                                            |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Body shells and target-surface raycasts | Scout's corset and belts followed the narrower waist. Plate shorts widened with the hips.               | Generate against the target. Do not add a second displacement.                                                                                                          |
| Fixed profiles and their hardware       | Both cuirasses kept the old waist radius. The shorts covered parts of the side plates and brass edging. | Move profiles and attached trim together using the displacement between corresponding rigged bodies. Preserve the authored offset rather than snapping metal onto skin. |
| Unchanged regions                       | Scout's sole exposed skin on toe-off on **both** bodies.                                                | Treat it as a pre-existing boot issue. A convex hull in rest pose does not guarantee clearance when the toes bend.                                                      |

Narrowing the shoulders exposed two dependencies. Scout's shoulder-based lateral cut removed faces at the hips. Use height alone for trousers and exclude the arms only near the top of the corset. For plate, fit the profiles **before** transferring skin weights so the bracers sample the relocated wrists.

Inspect front, back, profile and oblique views at matched points in walk, idle and nervous idle. Temporarily highlight the body to spot skin breakthroughs, then inspect normal materials for missing trim, floating straps and cloth crossing plate. In the fitted samples the waist followed the new silhouette and the hip trim reappeared. This is not a collision solver or a guarantee for untested poses. Keep comparison renders temporary.

## 5. Outfit Catalog

Both `human-female` and `human-female-athletic` have separate overlays for the following outfits. They share material swatches, not mesh files.

| Outfit                    | Description                                                                                                                                                                                                                                                               |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `scout-corset`            | Light armor: charcoal trousers, lighter charcoal linen shirt/sleeves, dark laced leather corset with tan front panel, high flared collar, layered pauldrons, full dark gauntlets, buckled belts/straps (no scabbards), tan knee guards, scalloped boot cuffs, dark boots. |
| `plate-cuirass`           | Midnight plate with fitted leather sleeves, folded cuffs, overlapping waist and hip plates, bracers and tall leather boots.                                                                                                                                               |
| `plate-cuirass-pauldrons` | Plate cuirass with asymmetric pauldrons and brass chevrons on the back.                                                                                                                                                                                                   |
