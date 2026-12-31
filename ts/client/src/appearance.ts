import type { Material } from '@babylonjs/core/Materials/material';
import { PBRMaterial } from '@babylonjs/core/Materials/PBR/pbrMaterial';
import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial';
import { Texture } from '@babylonjs/core/Materials/Textures/texture';
import { Color3 } from '@babylonjs/core/Maths/math.color';
import type { AbstractMesh } from '@babylonjs/core/Meshes/abstractMesh';
import { TransformNode } from '@babylonjs/core/Meshes/transformNode';
import type { Scene } from '@babylonjs/core/scene';
import { assetUrl, fetchAssetJson, isDebugBuild } from 'lib/asset';
import type { GearSlot, UnitAppearance, UnitState } from 'lib/gameJunk';
import { createCapsuleActor, type UnitActor, type UnitActorFactory } from './playback';
import { type RigInstance, RigLibrary, type StaticMeshInstance } from './rig';

export const DEFAULT_UNITS_CATALOG_PATH = 'catalogs/units.json';
export const DEFAULT_OUTFITS_CATALOG_PATH = 'catalogs/outfits.json';

export type TintMap = Record<string, string>;
export type BaseTintsMap = Record<string, TintMap>;

const catalogCache = new Map<string, Promise<AppearanceCatalog>>();

export function loadAppearanceCatalog(
  unitsPath: string = DEFAULT_UNITS_CATALOG_PATH,
  outfitsPath: string = DEFAULT_OUTFITS_CATALOG_PATH,
): Promise<AppearanceCatalog> {
  const key = `${unitsPath}|${outfitsPath}`;
  let pending = catalogCache.get(key);
  if (!pending) {
    pending = Promise.all([
      fetchAssetJson(assetUrl(unitsPath)) as Promise<Record<string, ArchetypeSpec>>,
      fetchAssetJson(assetUrl(outfitsPath)) as Promise<Record<string, OutfitSpec>>,
    ])
      .then(([archetypes, outfits]) => ({ archetypes, outfits, gear: {} }))
      .catch(err => {
        catalogCache.delete(key);
        throw err;
      });
    catalogCache.set(key, pending);
  }
  return pending;
}

export interface BoneSocket {
  bone: string;
  offset?: [number, number, number];
  rotation?: [number, number, number];
  scale?: number;
}

export interface ArchetypeSpec {
  label: string;
  mesh?: string;
  defaultIdle: string;
  clips: Record<string, string>;
  sockets?: Partial<Record<GearSlot, BoneSocket>>;
}

export interface OutfitAsset {
  mesh?: string;
  overlays?: string[];
  textures?: Record<string, string>;
  baseTints?: BaseTintsMap;
}

export interface OutfitSpec {
  label: string;
  baseTints?: BaseTintsMap;
  byArchetype: Record<string, OutfitAsset>;
}

export interface BoneMeshGearSpec {
  slot: GearSlot;
  label: string;
  kind: 'bone-mesh';
  mesh: string;
  byArchetype?: Record<string, Partial<BoneSocket>>;
}

export type GearSpec = BoneMeshGearSpec;

export interface AppearanceCatalog {
  archetypes: Record<string, ArchetypeSpec>;
  outfits: Record<string, OutfitSpec>;
  gear: Record<string, GearSpec>;
}

export function resolveEffectiveTints(
  outfit: OutfitSpec,
  outfitAsset: OutfitAsset,
  appearance: UnitAppearance,
): TintMap | undefined {
  const preset = appearance.baseTint ?? 'default';
  const specBase = outfit.baseTints?.[preset] ?? outfit.baseTints?.default;
  const assetBase = outfitAsset.baseTints?.[preset] ?? outfitAsset.baseTints?.default;
  return specBase || assetBase || appearance.tints
    ? { ...specBase, ...assetBase, ...appearance.tints }
    : undefined;
}

export type AppearanceResolver = (unit: UnitState, index: number) => UnitAppearance;

/**
 * Builds a UnitActorFactory backed by AppearanceCatalog + RigLibrary.
 * Supports live swapping of full outfit sets, rigid bone-mounted gear, and material tints.
 */
export function createAppearanceActorFactory(
  catalogSource: AppearanceCatalog | Promise<AppearanceCatalog>,
  resolveDefault: AppearanceResolver,
): UnitActorFactory {
  let library: RigLibrary | undefined;
  const catalogPromise = Promise.resolve(catalogSource);

  return (unit, index, scene: Scene): UnitActor => {
    library ??= new RigLibrary(scene);
    const root = new TransformNode(`actor-${unit.id}`, scene);

    let placeholder: UnitActor | undefined = createCapsuleActor(unit, index, scene);
    placeholder.root.parent = root;

    let rig: RigInstance | undefined;
    let rigKey: string | undefined;
    let idleClip = 'idle';
    let moving = false;
    let loadGen = 0;
    const attachments: { slot: GearSlot; inst: StaticMeshInstance }[] = [];
    const ownedMaterials: Material[] = [];
    const ownedTextures: Texture[] = [];
    const baseColors = new Map<Material, Color3>();

    const clearCurrent = () => {
      for (const a of attachments) a.inst.dispose();
      attachments.length = 0;
      for (const m of ownedMaterials) m.dispose(false, false);
      ownedMaterials.length = 0;
      for (const t of ownedTextures) t.dispose();
      ownedTextures.length = 0;
      baseColors.clear();
      rig?.dispose();
      rig = undefined;
      rigKey = undefined;
    };

    const applyMotion = (r: RigInstance, prevState?: { clipName: string; frame: number }) => {
      const targetClip = moving ? 'walk' : idleClip;
      const startFrame = prevState?.clipName === targetClip ? prevState.frame : undefined;
      if (!r.play(targetClip, true, startFrame)) {
        r.pose('walk');
      }
    };

    const applyAppearance = (appearance: UnitAppearance) => {
      const gen = ++loadGen;
      catalogPromise
        .then(catalog => {
          if (gen !== loadGen || root.isDisposed()) return;
          const arch = catalog.archetypes[appearance.archetype];
          const outfit = catalog.outfits[appearance.outfit];
          const outfitAsset = outfit?.byArchetype[appearance.archetype];
          const baseMesh = outfitAsset?.mesh ?? arch?.mesh;
          if (!arch || !outfitAsset || !baseMesh) {
            console.warn(`Unknown appearance (${appearance.archetype}/${appearance.outfit}) for ${unit.id}`);
            return;
          }

          const effectiveTints = resolveEffectiveTints(outfit, outfitAsset, appearance);
          const equipEntries = Object.entries(appearance.equip ?? {})
            .map(([slot, itemId]) => {
              const item = itemId ? catalog.gear[itemId] : undefined;
              return item && item.slot === slot ? ([slot as GearSlot, item] as const) : undefined;
            })
            .filter((e): e is readonly [GearSlot, GearSpec] => e !== undefined);

          const nextKey = [
            appearance.archetype,
            appearance.outfit,
            ...equipEntries.map(([slot, item]) => `${slot}=${item.mesh}`).sort(),
          ].join('|');

          // Fast path: tint-only update on the active rig — avoids teardown and T-pose flash.
          if (rig && nextKey === rigKey) {
            applyMaterialTints(rig.meshes, effectiveTints, ownedMaterials, baseColors);
            for (const { slot, inst } of attachments) {
              applyTintToAll(inst.meshes, effectiveTints?.[slot], ownedMaterials, baseColors);
            }
            return;
          }

          const meshUrl = assetUrl(baseMesh);
          const overlayUrls = (outfitAsset.overlays ?? []).map(p => assetUrl(p));
          const clipUrls = Object.fromEntries(
            Object.entries(arch.clips).map(([k, p]) => [k, assetUrl(p)]),
          );

          return Promise.all([
            library!.instantiate(`${unit.id}-${gen}`, meshUrl, clipUrls, overlayUrls),
            ...equipEntries.map(([slot, item]) =>
              library!.instantiateStatic(`${unit.id}-${gen}-${slot}`, assetUrl(item.mesh))
            ),
          ]).then(([nextRig, ...nextProps]) => {
            if (gen !== loadGen || root.isDisposed()) {
              nextRig.dispose();
              for (const p of nextProps) p.dispose();
              return;
            }

            const prevState = rig?.getPlaybackState();
            placeholder?.dispose();
            placeholder = undefined;
            clearCurrent();

            nextRig.root.parent = root;
            rig = nextRig;
            rigKey = nextKey;
            idleClip = arch.defaultIdle;

            applyMaterialOverrides(
              nextRig.meshes,
              outfitAsset.textures,
              effectiveTints,
              scene,
              ownedMaterials,
              ownedTextures,
              baseColors,
            );

            equipEntries.forEach(([slot, item], i) => {
              const prop = nextProps[i]!;
              const baseSocket = arch.sockets?.[slot];
              const override = item.byArchetype?.[appearance.archetype];
              const boneName = override?.bone ?? baseSocket?.bone;
              const boneNode = boneName ? nextRig.getNode(boneName) : undefined;
              prop.root.parent = boneNode ?? nextRig.root;

              const offset = override?.offset ?? baseSocket?.offset;
              if (offset) prop.root.position.set(offset[0], offset[1], offset[2]);
              const rot = override?.rotation ?? baseSocket?.rotation;
              if (rot) prop.root.rotation.set(rot[0], rot[1], rot[2]);
              const scale = override?.scale ?? baseSocket?.scale;
              if (scale !== undefined) prop.root.scaling.setAll(scale);

              const slotTint = effectiveTints?.[slot];
              if (slotTint) {
                applyTintToAll(prop.meshes, slotTint, ownedMaterials, baseColors);
              }
              attachments.push({ slot, inst: prop });
            });

            applyMotion(nextRig, prevState);
          });
        })
        .catch(err => {
          console.error(`Failed to load appearance for ${unit.id}:`, err);
        });
    };

    applyAppearance(unit.appearance ?? resolveDefault(unit, index));

    return {
      root,
      setMoving(next) {
        moving = next;
        if (rig) applyMotion(rig);
      },
      setAppearance: applyAppearance,
      dispose() {
        loadGen++;
        placeholder?.dispose();
        placeholder = undefined;
        clearCurrent();
        root.dispose();
      },
    };
  };
}

function applyMaterialOverrides(
  meshes: readonly AbstractMesh[],
  textures: Record<string, string> | undefined,
  tints: Record<string, string> | undefined,
  scene: Scene,
  ownedMaterials: Material[],
  ownedTextures: Texture[],
  baseColors: Map<Material, Color3>,
): void {
  if (!textures && !tints) return;
  const cloned = new Map<Material, Material>();

  for (const mesh of meshes) {
    const mat = mesh.material;
    if (!mat) continue;
    const texPath = textures?.[mat.name];
    const tintHex = tints?.[mat.name];
    if (!texPath && !tintHex) continue;

    let next = cloned.get(mat);
    if (!next) {
      next = ensureCloned(mat, ownedMaterials, baseColors);
      cloned.set(mat, next);

      if (texPath) {
        const tex = new Texture(assetUrl(texPath), scene, false, false);
        ownedTextures.push(tex);
        if (next instanceof PBRMaterial) next.albedoTexture = tex;
        else if (next instanceof StandardMaterial) next.diffuseTexture = tex;
      }
      if (tintHex) setMaterialColor(next, Color3.FromHexString(tintHex));
    }
    mesh.material = next;
  }

  if (isDebugBuild() && tints) {
    const known = new Set(meshes.map(m => m.material?.name).filter((n): n is string => Boolean(n)));
    for (const key of Object.keys(tints)) {
      if (!known.has(key) && key !== 'helm' && key !== 'weapon' && key !== 'offhand') {
        console.warn(`Unknown tint slot "${key}" (available: ${[...known].join(', ')})`);
      }
    }
  }
}

function applyMaterialTints(
  meshes: readonly AbstractMesh[],
  tints: Record<string, string> | undefined,
  ownedMaterials: Material[],
  baseColors: Map<Material, Color3>,
): void {
  const cloned = new Map<Material, Material>();
  for (const mesh of meshes) {
    const mat = mesh.material;
    if (!mat) continue;

    const tintHex = tints?.[mat.name];
    if (!tintHex && !baseColors.has(mat)) continue;

    let target = cloned.get(mat);
    if (!target) {
      target = ensureCloned(mat, ownedMaterials, baseColors);
      cloned.set(mat, target);
      const nextColor = tintHex ? Color3.FromHexString(tintHex) : baseColors.get(target);
      if (nextColor) setMaterialColor(target, nextColor);
    }
    mesh.material = target;
  }
}

function applyTintToAll(
  meshes: readonly AbstractMesh[],
  hex: string | undefined,
  ownedMaterials: Material[],
  baseColors: Map<Material, Color3>,
): void {
  const color = hex ? Color3.FromHexString(hex) : undefined;
  const cloned = new Map<Material, Material>();
  for (const mesh of meshes) {
    const mat = mesh.material;
    if (!mat) continue;
    if (!color && !baseColors.has(mat)) continue;
    let next = cloned.get(mat);
    if (!next) {
      next = ensureCloned(mat, ownedMaterials, baseColors);
      cloned.set(mat, next);
      const nextColor = color ?? baseColors.get(next);
      if (nextColor) setMaterialColor(next, nextColor);
    }
    mesh.material = next;
  }
}

function ensureCloned(
  mat: Material,
  ownedMaterials: Material[],
  baseColors: Map<Material, Color3>,
): Material {
  if (baseColors.has(mat)) return mat;
  const orig = getMaterialColor(mat);
  const next = mat.clone(mat.name) ?? mat;
  if (next !== mat) ownedMaterials.push(next);
  if (orig) baseColors.set(next, orig.clone());
  return next;
}

function getMaterialColor(mat: Material): Color3 | undefined {
  if (mat instanceof PBRMaterial) return mat.albedoColor;
  if (mat instanceof StandardMaterial) return mat.diffuseColor;
  return undefined;
}

// Dark leather/charcoal tints darker than ~#383432 crush to flat black under runtime lighting (see assets/outfits.md).
function setMaterialColor(mat: Material, color: Color3): void {
  if (mat instanceof PBRMaterial) mat.albedoColor = color;
  else if (mat instanceof StandardMaterial) mat.diffuseColor = color;
}
