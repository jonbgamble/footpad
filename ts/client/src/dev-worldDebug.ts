/**
 * THROW-AWAY DEV HARNESS: live LOS ray visualizer + tactical collider wireframe toggle
 * for verifying TacticalWorld queries in the viewport.
 *
 * Delete this file and remove its lines in ts/client/src/client.main.ts when real HUD/debug tools land.
 */
import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial';
import { Color3 } from '@babylonjs/core/Maths/math.color';
import { Vector3 } from '@babylonjs/core/Maths/math.vector';
import { CreateBox } from '@babylonjs/core/Meshes/Builders/boxBuilder';
import { CreateCylinder } from '@babylonjs/core/Meshes/Builders/cylinderBuilder';
import { CreateLines } from '@babylonjs/core/Meshes/Builders/linesBuilder';
import type { LinesMesh } from '@babylonjs/core/Meshes/linesMesh';
import type { Mesh } from '@babylonjs/core/Meshes/mesh';
import { TransformNode } from '@babylonjs/core/Meshes/transformNode';
import { type PropCatalog, TacticalLayer } from 'lib/map';
import { DEFAULT_UNIT_EYE_HEIGHT, DEFAULT_UNIT_HEIGHT, DEFAULT_UNIT_RADIUS } from 'lib/tacticalWorld';
import type { TacticalWorld, UnitVolume } from 'lib/world';
import type { Planner } from './planner';
import type { Playback } from './playback';
import type { Player } from './player';

export function mountDevWorldDebug(
  hudEl: HTMLElement,
  player: Player,
  planner: Planner,
  playback: Playback,
  world: TacticalWorld,
  catalog: PropCatalog,
): () => void {
  const { scene } = playback;
  let showLos = true;
  let showColliders = false;
  const losLines = new Map<string, LinesMesh>();
  let colliderRoot: TransformNode | undefined;
  let colliderMats: StandardMaterial[] = [];

  const panel = document.createElement('div');
  panel.className = 'dev-worldDebug';
  panel.style.cssText =
    'margin-top:8px;padding-top:8px;border-top:1px solid rgba(255,255,255,0.12);font-size:12px;';

  const row = document.createElement('div');
  row.style.cssText = 'display:flex;gap:10px;align-items:center;';

  const mkToggle = (label: string, checked: boolean, onChange: (v: boolean) => void) => {
    const lbl = document.createElement('label');
    lbl.style.cssText = 'display:flex;gap:4px;align-items:center;cursor:pointer;';
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = checked;
    cb.addEventListener('change', () => onChange(cb.checked));
    lbl.append(cb, label);
    return lbl;
  };

  const statusEl = document.createElement('div');
  statusEl.style.cssText = 'margin-top:4px;opacity:0.85;font-family:monospace;font-size:11px;';

  row.append(
    mkToggle('LOS rays', showLos, v => {
      showLos = v;
      if (!v) clearLosLines();
    }),
    mkToggle('Colliders', showColliders, v => {
      showColliders = v;
      syncColliders();
    }),
  );
  panel.append(row, statusEl);
  hudEl.append(panel);

  const clearLosLines = () => {
    for (const l of losLines.values()) l.dispose();
    losLines.clear();
  };

  const syncColliders = () => {
    colliderRoot?.dispose(false, true);
    colliderRoot = undefined;
    for (const m of colliderMats) m.dispose();
    colliderMats = [];
    if (!showColliders) return;

    colliderRoot = new TransformNode('dev-collider-debug', scene);
    const makeMat = (name: string, color: Color3) => {
      const m = new StandardMaterial(name, scene);
      m.emissiveColor = color;
      m.disableLighting = true;
      m.wireframe = true;
      colliderMats.push(m);
      return m;
    };
    const matMove = makeMat('dbg-move', new Color3(0.98, 0.72, 0.2));
    const matLos = makeMat('dbg-los', new Color3(0.3, 0.9, 0.45));
    const matWalk = makeMat('dbg-walk', new Color3(0.3, 0.85, 0.98));

    for (const prop of world.map.props) {
      if (prop.active === false) continue;
      const arch = catalog[prop.archetype];
      if (!arch) continue;
      const node = new TransformNode(`dbg-prop-${prop.id}`, scene);
      node.parent = colliderRoot;
      node.position.set(prop.pos.x, prop.pos.y, prop.pos.z);
      node.rotation.set(prop.rotX ?? 0, prop.rotY ?? 0, prop.rotZ ?? 0);
      if (prop.scale) node.scaling.set(prop.scale.x, prop.scale.y, prop.scale.z);

      arch.colliders.forEach((part, idx) => {
        let mesh: Mesh | undefined;
        const s = part.shape;
        if (s.kind === 'box') {
          mesh = CreateBox(
            `dbg-${prop.id}-${idx}`,
            {
              width: s.halfExtents.x * 2 + 0.04,
              height: s.halfExtents.y * 2 + 0.04,
              depth: s.halfExtents.z * 2 + 0.04,
            },
            scene,
          );
          mesh.position.set(s.center.x, s.center.y, s.center.z);
        } else if (s.kind === 'cylinder') {
          mesh = CreateCylinder(
            `dbg-${prop.id}-${idx}`,
            { diameter: s.radius * 2 + 0.04, height: s.height + 0.04, tessellation: 14 },
            scene,
          );
          mesh.position.set(s.base.x, s.base.y + s.height / 2, s.base.z);
        }
        if (!mesh) return;
        mesh.parent = node;
        mesh.isPickable = false;
        mesh.material = (part.layers & TacticalLayer.WALKABLE) !== 0
          ? matWalk
          : (part.layers & TacticalLayer.MOVE) !== 0
          ? matMove
          : matLos;
      });
    }
  };

  let lastKey = '';
  const renderObs = scene.onBeforeRenderObservable.add(() => {
    const mission = player.snapshot.mission;
    const selectedId = planner.selectedUnitId;
    if (!showLos || !mission || !selectedId) {
      statusEl.textContent = '';
      if (losLines.size) clearLosLines();
      lastKey = '';
      return;
    }

    const volumes: UnitVolume[] = [];
    for (const u of mission.units) {
      const root = playback.getActorRoot(u.id);
      const p = root ? root.position : u.position;
      volumes.push({
        id: u.id,
        pos: { x: p.x, y: p.y, z: p.z },
        radius: DEFAULT_UNIT_RADIUS,
        height: DEFAULT_UNIT_HEIGHT,
        eyeHeight: DEFAULT_UNIT_EYE_HEIGHT,
      });
    }

    const key = selectedId
      + ':'
      + volumes.map(v => `${v.pos.x.toFixed(2)},${v.pos.y.toFixed(2)},${v.pos.z.toFixed(2)}`).join('|');
    if (key === lastKey) return;
    lastKey = key;

    const obs = volumes.find(v => v.id === selectedId);
    if (!obs) {
      clearLosLines();
      return;
    }

    const summary: string[] = [];
    const activeKeys = new Set<string>();
    const eye = new Vector3(obs.pos.x, obs.pos.y + obs.eyeHeight, obs.pos.z);

    for (const target of volumes) {
      if (target.id === obs.id) continue;
      const res = world.checkLos(obs, target, volumes);
      const targetName = mission.units.find(u => u.id === target.id)?.name ?? target.id;
      const pct = Math.round(res.visibility * 100);
      summary.push(
        res.clear
          ? `→ ${targetName}: ${pct}%`
          : `→ ${targetName}: blocked (${res.blockedBy?.propId ?? res.blockedBy?.unitId ?? 'terrain'})`,
      );

      const end = res.clear
        ? new Vector3(target.pos.x, target.pos.y + target.height * 0.72, target.pos.z)
        : new Vector3(
          res.blockedBy?.point.x ?? target.pos.x,
          res.blockedBy?.point.y ?? target.pos.y + 1.2,
          res.blockedBy?.point.z ?? target.pos.z,
        );

      const lineKey = `${obs.id}-${target.id}`;
      activeKeys.add(lineKey);
      const existing = losLines.get(lineKey);
      const line = existing
        ? CreateLines(`los-${lineKey}`, { points: [eye, end], instance: existing })
        : CreateLines(`los-${lineKey}`, { points: [eye, end], updatable: true }, scene);
      line.color = res.clear ? new Color3(0.35, 0.95, 0.5) : new Color3(0.95, 0.3, 0.3);
      line.isPickable = false;
      if (!existing) losLines.set(lineKey, line);
    }

    for (const [k, l] of losLines) {
      if (!activeKeys.has(k)) {
        l.dispose();
        losLines.delete(k);
      }
    }

    statusEl.textContent = summary.join(' · ');
  });

  return () => {
    scene.onBeforeRenderObservable.remove(renderObs);
    clearLosLines();
    colliderRoot?.dispose(false, true);
    for (const m of colliderMats) m.dispose();
    panel.remove();
  };
}
