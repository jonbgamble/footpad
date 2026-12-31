import type { Material } from '@babylonjs/core/Materials/material';
import { PBRMaterial } from '@babylonjs/core/Materials/PBR/pbrMaterial';
import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial';
import { Texture } from '@babylonjs/core/Materials/Textures/texture';
import { Color3 } from '@babylonjs/core/Maths/math.color';
import type { AbstractMesh } from '@babylonjs/core/Meshes/abstractMesh';
import { TransformNode } from '@babylonjs/core/Meshes/transformNode';
import type { Scene } from '@babylonjs/core/scene';
import { assetUrl } from 'lib/asset';
import type { GearSlot, UnitAppearance, UnitState } from 'lib/gameJunk';
import { createCapsuleActor, type UnitActor, type UnitActorFactory } from './playback';
import { type RigInstance, RigLibrary, type StaticMeshInstance } from './rig';

export interface BoneSocket {
  bone: string;
  offset?: [number, number, number];
  rotation?: [number, number, number];
  scale?: number;
}

export interface ArchetypeSpec {
  label: string;
  defaultIdle: string;
  clips: Record<string, string>;
  sockets?: Partial<Record<GearSlot, BoneSocket>>;
}

export interface OutfitAsset {
  mesh: string;
  overlays?: string[];
  textures?: Record<string, string>;
}

export interface OutfitSpec {
  label: string;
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

export type AppearanceResolver = (unit: UnitState, index: number) => UnitAppearance;

/**
 * Builds a UnitActorFactory backed by AppearanceCatalog + RigLibrary.
 * Supports live swapping of full outfit sets, rigid bone-mounted gear, and material tints.
 */
export function createAppearanceActorFactory(
  catalog: AppearanceCatalog,
  resolveDefault: AppearanceResolver,
): UnitActorFactory {
  let library: RigLibrary | undefined;

  return (unit, index, scene: Scene): UnitActor => {
    library ??= new RigLibrary(scene);
    const root = new TransformNode(`actor-${unit.id}`, scene);

    let placeholder: UnitActor | undefined = createCapsuleActor(unit, index, scene);
    placeholder.root.parent = root;

    let rig: RigInstance | undefined;
    let idleClip = 'idle';
    let moving = false;
    let loadGen = 0;
    const attachments: StaticMeshInstance[] = [];
    const ownedMaterials: Material[] = [];
    const ownedTextures: Texture[] = [];

    const clearCurrent = () => {
      for (const a of attachments) a.dispose();
      attachments.length = 0;
      for (const m of ownedMaterials) m.dispose(false, false);
      ownedMaterials.length = 0;
      for (const t of ownedTextures) t.dispose();
      ownedTextures.length = 0;
      rig?.dispose();
      rig = undefined;
    };

    const applyMotion = (r: RigInstance) => {
      if (moving) {
        r.play('walk', true);
      } else if (!r.play(idleClip, true)) {
        r.pose('walk');
      }
    };

    const applyAppearance = (appearance: UnitAppearance) => {
      const gen = ++loadGen;
      const arch = catalog.archetypes[appearance.archetype];
      const outfit = catalog.outfits[appearance.outfit];
      const outfitAsset = outfit?.byArchetype[appearance.archetype];
      if (!arch || !outfitAsset) {
        console.warn(`Unknown appearance (${appearance.archetype}/${appearance.outfit}) for ${unit.id}`);
        return;
      }

      const meshUrl = assetUrl(outfitAsset.mesh);
      const overlayUrls = (outfitAsset.overlays ?? []).map(p => assetUrl(p));
      const clipUrls = Object.fromEntries(
        Object.entries(arch.clips).map(([k, p]) => [k, assetUrl(p)]),
      );

      const equipEntries = Object.entries(appearance.equip ?? {})
        .map(([slot, itemId]) => {
          const item = itemId ? catalog.gear[itemId] : undefined;
          return item && item.slot === slot ? ([slot as GearSlot, item] as const) : undefined;
        })
        .filter((e): e is readonly [GearSlot, GearSpec] => e !== undefined);

      Promise.all([
        library!.instantiate(`${unit.id}-${gen}`, meshUrl, clipUrls, overlayUrls),
        ...equipEntries.map(([slot, item]) =>
          library!.instantiateStatic(`${unit.id}-${gen}-${slot}`, assetUrl(item.mesh))
        ),
      ])
        .then(([nextRig, ...nextProps]) => {
          if (gen !== loadGen || root.isDisposed()) {
            nextRig.dispose();
            for (const p of nextProps) p.dispose();
            return;
          }

          placeholder?.dispose();
          placeholder = undefined;
          clearCurrent();

          nextRig.root.parent = root;
          rig = nextRig;
          idleClip = arch.defaultIdle;

          applyMaterialOverrides(
            nextRig.meshes,
            outfitAsset.textures,
            appearance.tints,
            scene,
            ownedMaterials,
            ownedTextures,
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

            const slotTint = appearance.tints?.[slot];
            if (slotTint) {
              applyTintToAll(prop.meshes, slotTint, ownedMaterials);
            }
            attachments.push(prop);
          });

          applyMotion(nextRig);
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
      next = mat.clone(`${mat.name}-inst`) ?? mat;
      if (next !== mat) ownedMaterials.push(next);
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
}

function applyTintToAll(
  meshes: readonly AbstractMesh[],
  hex: string,
  ownedMaterials: Material[],
): void {
  const color = Color3.FromHexString(hex);
  const cloned = new Map<Material, Material>();
  for (const mesh of meshes) {
    const mat = mesh.material;
    if (!mat) continue;
    let next = cloned.get(mat);
    if (!next) {
      next = mat.clone(`${mat.name}-tint`) ?? mat;
      if (next !== mat) ownedMaterials.push(next);
      cloned.set(mat, next);
      setMaterialColor(next, color);
    }
    mesh.material = next;
  }
}

function setMaterialColor(mat: Material, color: Color3): void {
  if (mat instanceof PBRMaterial) mat.albedoColor = color;
  else if (mat instanceof StandardMaterial) mat.diffuseColor = color;
}
