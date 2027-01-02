import type { Material } from '@babylonjs/core/Materials/material';
import { PBRMaterial } from '@babylonjs/core/Materials/PBR/pbrMaterial';
import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial';
import { Texture } from '@babylonjs/core/Materials/Textures/texture';
import { Color3 } from '@babylonjs/core/Maths/math.color';
import type { AbstractMesh } from '@babylonjs/core/Meshes/abstractMesh';
import { TransformNode } from '@babylonjs/core/Meshes/transformNode';
import type { Scene } from '@babylonjs/core/scene';
import { assetUrl, fetchAssetJson, isDebugBuild } from 'lib/asset.ts';
import type { MovePace } from 'lib/encounter.ts';
import { ENV_OWNER_ID, type GearSlot, type UnitAppearance, type UnitState } from 'lib/unit.ts';
import { createCapsuleActor, type UnitActor, type UnitActorFactory } from './playback.ts';
import { type RigInstance, RigLibrary, type StaticMeshInstance } from './rig.ts';
import type { SpringChainSpec, SpringColliderSpec } from './springBones.ts';

export const DEFAULT_UNITS_CATALOG_PATH = 'catalogs/units.json';
export const DEFAULT_OUTFITS_CATALOG_PATH = 'catalogs/outfits.json';

export type TintMap = Record<string, string>;
export type BaseTintsMap = Record<string, TintMap>;

let catalogCache: { key: string; pending: Promise<AppearanceCatalog> } | undefined;

export function loadAppearanceCatalog(
  unitsPath: string = DEFAULT_UNITS_CATALOG_PATH,
  outfitsPath: string = DEFAULT_OUTFITS_CATALOG_PATH,
): Promise<AppearanceCatalog> {
  const hairUrl = assetUrl('catalogs/hair.json');
  const key = `${assetUrl(unitsPath)}|${assetUrl(outfitsPath)}|${hairUrl}`;
  if (catalogCache?.key === key) return catalogCache.pending;
  const pending = Promise.all([
    fetchAssetJson(assetUrl(unitsPath)) as Promise<Record<string, ArchetypeSpec>>,
    fetchAssetJson(assetUrl(outfitsPath)) as Promise<Record<string, OutfitSpec>>,
    fetchAssetJson(hairUrl) as Promise<AppearanceCatalog['hair']>,
  ]).then(([archetypes, outfits, hair]) => ({ archetypes, outfits, hair, gear: {} }));
  catalogCache = { key, pending };
  pending.catch(() => {
    if (catalogCache?.pending === pending) catalogCache = undefined;
  });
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
  tints?: TintMap;
  textures?: Record<string, string>;
  defaultIdle: string;
  clips: Record<string, string>;
  sockets?: Partial<Record<GearSlot, BoneSocket>>;
  springColliders?: SpringColliderSpec[];
}

export interface OutfitAsset {
  mesh?: string;
  overlays?: string[];
  textures?: Record<string, string>;
  /** Optional grayscale alpha-test mask (white = visible, black = hidden) applied to the `body` material. */
  hideMask?: string;
  baseTints?: BaseTintsMap;
  springChains?: SpringChainSpec[];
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
  hair: Record<
    string,
    {
      label: string;
      byArchetype: Record<string, string>;
      texture?: string;
      roots?: boolean;
      springChains?: SpringChainSpec[];
    }
  >;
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
  return specBase || assetBase || appearance.tints || appearance.hair
    ? { ...specBase, ...assetBase, ...(appearance.hair && { hair: '#674533' }), ...appearance.tints }
    : undefined;
}

export type AppearanceResolver = (unit: UnitState, index: number) => UnitAppearance;

const PACE_CLIP: Record<MovePace, string> = {
  sneak: 'sneak-fast',
  sprint: 'run',
};

// Measured stance-phase ground speed (m/s per 1.0m Hips height) from www/anim/*.anim.glb.
const CLIP_NORM_SPEED: Readonly<Record<string, number>> = {
  'sneak-fast': 3.59,
  walk: 1.19,
  run: 3.58,
};

/**
 * Builds a UnitActorFactory backed by AppearanceCatalog + RigLibrary.
 * Supports live swapping of full outfit sets, rigid bone-mounted gear, and material tints.
 */
export function createAppearanceActorFactory(
  catalogSource: AppearanceCatalog | Promise<AppearanceCatalog>,
  resolveDefault?: AppearanceResolver,
): UnitActorFactory {
  let library: RigLibrary | undefined;
  const catalogPromise = Promise.resolve(catalogSource);

  return (unit, index, scene: Scene): UnitActor => {
    library ??= new RigLibrary(scene);
    const root = new TransformNode(`actor-${unit.id}`, scene);

    let placeholder: UnitActor | undefined = createCapsuleActor(unit, index, scene);
    placeholder.root.parent = root;

    const model = createAppearanceModel(scene, library, unit.id);
    const isEnv = unit.ownerId === ENV_OWNER_ID;
    let moving = false;
    let movePace: MovePace = 'sneak';
    let speedMps = 0;
    let hipsY = 1;
    let idle = 'idle';
    const currentClip =
      () => (moving ? (isEnv && movePace === 'sneak' ? 'walk' : PACE_CLIP[movePace]) : idle);
    const play = (rig: RigInstance, frame?: number) => {
      const clip = currentClip();
      const baseSpeed = moving ? CLIP_NORM_SPEED[clip] : undefined;
      const ratio = baseSpeed && speedMps > 0
        ? Math.max(0.1, Math.min(3, speedMps / (baseSpeed * hipsY)))
        : 1;
      if (!rig.play(clip, true, frame, ratio) && !rig.play('walk', true, frame, 1)) rig.pose('walk');
    };
    const applyAppearance = async (appearance: UnitAppearance) => {
      try {
        const catalog = await catalogPromise;
        if (root.isDisposed()) return;
        const previous = model.rig;
        const next = await model.apply(catalog, appearance);
        if (!next || next === previous || next !== model.rig) return;
        placeholder?.dispose();
        placeholder = undefined;
        next.root.parent = root;
        const hips = next.getNode('mixamorig:Hips');
        if (hips && hips.position.y > 0.1) hipsY = hips.position.y;
        idle = catalog.archetypes[appearance.archetype]!.defaultIdle;
        play(next,
          model.previousPlayback?.clipName === currentClip() ? model.previousPlayback.frame : undefined);
      } catch (err) {
        console.error(`Failed to load appearance for ${unit.id}:`, err);
      }
    };
    const initial = unit.appearance ?? resolveDefault?.(unit, index);
    if (initial) applyAppearance(initial);
    return {
      root,
      setMoving(next, pace = 'sneak', nextSpeedMps = 0) {
        moving = next;
        movePace = pace;
        speedMps = nextSpeedMps;
        if (model.rig) play(model.rig);
      },
      setAppearance: applyAppearance,
      dispose() {
        placeholder?.dispose();
        model.dispose();
        root.dispose();
      },
    };
  };
}

export function createAppearanceModel(scene: Scene, library: RigLibrary, id: string) {
  let rig: RigInstance | undefined;
  let rigKey: string | undefined;
  let previousPlayback: ReturnType<RigInstance['getPlaybackState']>;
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

  const apply = async (catalog: AppearanceCatalog, appearance: UnitAppearance) => {
    const gen = ++loadGen;
    const arch = catalog.archetypes[appearance.archetype];
    const outfit = catalog.outfits[appearance.outfit];
    const outfitAsset = outfit?.byArchetype[appearance.archetype];
    const baseMesh = outfitAsset?.mesh ?? arch?.mesh;
    if (!arch || !outfitAsset || !baseMesh) {
      throw new Error(`Unknown appearance (${appearance.archetype}/${appearance.outfit})`);
    }

    const effectiveTints = { ...arch.tints, ...resolveEffectiveTints(outfit, outfitAsset, appearance) };
    const equipEntries = Object.entries(appearance.equip ?? {})
      .map(([slot, itemId]) => {
        const item = itemId ? catalog.gear[itemId] : undefined;
        return item && item.slot === slot ? ([slot as GearSlot, item] as const) : undefined;
      })
      .filter((e): e is readonly [GearSlot, GearSpec] => e !== undefined);

    const meshUrl = assetUrl(baseMesh);
    const overlayUrls = (outfitAsset.overlays ?? []).map(p => assetUrl(p));
    const hair = appearance.hair ? catalog.hair[appearance.hair] : undefined;
    if (hair?.roots && effectiveTints?.hair) effectiveTints.hairRoots = effectiveTints.hair;
    const hairMesh = hair?.byArchetype[appearance.archetype];
    if (hairMesh) overlayUrls.push(assetUrl(hairMesh));
    const textures = {
      ...arch.textures,
      ...outfitAsset.textures,
      ...(hairMesh && hair?.texture && { hair: hair.texture }),
    };
    const clipUrls = Object.fromEntries(
      Object.entries(arch.clips).map(([k, p]) => [k, assetUrl(p)]),
    );
    const nextKey = JSON.stringify([
      arch.springColliders,
      outfitAsset.hideMask ? assetUrl(outfitAsset.hideMask) : undefined,
      outfitAsset.springChains,
      hair?.springChains,
      appearance.archetype,
      appearance.outfit,
      meshUrl,
      overlayUrls,
      clipUrls,
      arch.sockets,
      Object.entries(textures).map(([slot, path]) => [slot, assetUrl(path)]),
      equipEntries.map(([slot, item]) => [slot, assetUrl(item.mesh), item.byArchetype]),
    ]);

    // Fast path: tint-only update on the active rig — avoids teardown and T-pose flash.
    if (rig && nextKey === rigKey) {
      applyMaterialTints(rig.meshes, effectiveTints, ownedMaterials, baseColors);
      for (const { slot, inst } of attachments) {
        applyTintToAll(inst.meshes, effectiveTints?.[slot], ownedMaterials, baseColors);
      }
      return rig;
    }

    const [nextRig, ...nextProps] = await Promise.all([
      library.instantiate(`${id}-${gen}`, meshUrl, clipUrls, overlayUrls),
      ...equipEntries.map(([slot, item]) =>
        library.instantiateStatic(`${id}-${gen}-${slot}`, assetUrl(item.mesh))
      ),
    ]);
    if (gen !== loadGen || scene.isDisposed) {
      nextRig.dispose();
      for (const p of nextProps) p.dispose();
      return;
    }

    previousPlayback = rig?.getPlaybackState();
    clearCurrent();

    rig = nextRig;
    rigKey = nextKey;

    applyMaterialOverrides(
      nextRig.meshes,
      textures,
      effectiveTints,
      outfitAsset.hideMask,
      scene,
      ownedMaterials,
      ownedTextures,
      baseColors,
    );

    const springChains = [
      ...(outfitAsset.springChains ?? []),
      ...(hairMesh && hair?.springChains ? hair.springChains : []),
    ];
    if (springChains.length > 0) {
      nextRig.setSpringBones({
        chains: springChains,
        colliders: arch.springColliders,
      });
    }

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

    return rig;
  };

  return {
    apply,
    get rig() {
      return rig;
    },
    get previousPlayback() {
      return previousPlayback;
    },
    dispose() {
      loadGen++;
      clearCurrent();
    },
  };
}

function applyMaterialOverrides(
  meshes: readonly AbstractMesh[],
  textures: Record<string, string> | undefined,
  tints: Record<string, string> | undefined,
  hideMask: string | undefined,
  scene: Scene,
  ownedMaterials: Material[],
  ownedTextures: Texture[],
  baseColors: Map<Material, Color3>,
): void {
  if (!textures && !tints && !hideMask) return;
  const cloned = new Map<Material, Material>();

  for (const mesh of meshes) {
    const mat = mesh.material;
    if (!mat) continue;
    const texPath = textures?.[mat.name];
    const tintHex = tints?.[mat.name];
    const applyMask = Boolean(hideMask) && mat.name === 'body';
    if (!texPath && !tintHex && !applyMask) continue;

    let next = cloned.get(mat);
    if (!next) {
      next = ensureCloned(mat, ownedMaterials, baseColors);
      cloned.set(mat, next);
      if (mat.name === 'hair') next.backFaceCulling = false;

      if (texPath) {
        const tex = new Texture(assetUrl(texPath), scene, false, false);
        if (mat.name === 'hair' && next instanceof PBRMaterial) {
          tex.hasAlpha = true;
          next.useAlphaFromAlbedoTexture = true;
          next.transparencyMode = PBRMaterial.PBRMATERIAL_ALPHATEST;
          next.alphaCutOff = 0.38;
        }
        ownedTextures.push(tex);
        if (next instanceof PBRMaterial) next.albedoTexture = tex;
        else if (next instanceof StandardMaterial) next.diffuseTexture = tex;
      }
      if (applyMask && hideMask) {
        const maskTex = new Texture(assetUrl(hideMask), scene, false, false);
        maskTex.getAlphaFromRGB = true;
        ownedTextures.push(maskTex);
        if (next instanceof PBRMaterial) {
          next.opacityTexture = maskTex;
          next.transparencyMode = PBRMaterial.PBRMATERIAL_ALPHATEST;
          next.alphaCutOff = 0.5;
        } else if (next instanceof StandardMaterial) {
          next.opacityTexture = maskTex;
          next.alphaCutOff = 0.5;
        }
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
