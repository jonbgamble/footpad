import type { ArcRotateCamera } from '@babylonjs/core/Cameras/arcRotateCamera';
import type { AbstractMesh } from '@babylonjs/core/Meshes/abstractMesh';
import type { Scene } from '@babylonjs/core/scene';
import type { MapRenderer } from 'client/mapRenderer';
import type { TerrainDef, ZoneKind } from 'lib/map';
import type { Vec3 } from 'lib/protocol';
import { DEFAULT_UNIT_HEIGHT, DEFAULT_UNIT_RADIUS, sampleTerrain, unitToVolume } from 'lib/tacticalWorld';
import type { MapOverlay } from './mapOverlay';
import type { MapStore } from './mapStore';

export type MapToolId = 'select' | 'place' | 'sculpt' | 'zone' | 'waypoint' | 'test';
export type SculptBrushOp = 'raise' | 'lower' | 'smooth' | 'flatten';

export interface ToolContext {
  readonly scene: Scene;
  readonly canvas: HTMLCanvasElement;
  readonly camera: ArcRotateCamera;
  readonly store: MapStore;
  readonly overlay: MapOverlay;
  getRenderer(): MapRenderer | undefined;
  readonly gridSnap: number;
  readonly snapToGround: boolean;
  readonly activeArchetype: string;
  readonly activeZoneKind: ZoneKind;
  readonly activeZoneShape: 'box' | 'cylinder';
  readonly activeWaypointGroup: string;
  readonly sculptOp: SculptBrushOp;
  readonly brushRadius: number;
  readonly brushStrength: number;
  setStatus(text: string): void;
}

export interface MapTool {
  readonly id: MapToolId;
  readonly label: string;
  activate?(ctx: ToolContext): void;
  deactivate?(ctx: ToolContext): void;
  onPointerDown?(ctx: ToolContext, x: number, y: number, shiftKey: boolean): void;
  onPointerMove?(ctx: ToolContext, x: number, y: number, shiftKey: boolean): void;
  onPointerUp?(ctx: ToolContext): void;
}

function snapCoord(v: number, step: number): number {
  return step > 0 ? Math.round(v / step) * step : Math.round(v * 100) / 100;
}

function pickGroundPoint(ctx: ToolContext, x: number, y: number): Vec3 | undefined {
  const renderer = ctx.getRenderer();
  if (!renderer) return undefined;
  const pick = ctx.scene.pick(x, y, (m: AbstractMesh) => m === renderer.ground);
  if (!pick?.hit || !pick.pickedPoint) return undefined;
  const px = snapCoord(pick.pickedPoint.x, ctx.gridSnap);
  const pz = snapCoord(pick.pickedPoint.z, ctx.gridSnap);
  const py = ctx.snapToGround
    ? (sampleTerrain(ctx.store.snapshot.map.terrain, px, pz)?.y ?? pick.pickedPoint.y)
    : pick.pickedPoint.y;
  return { x: px, y: Math.round(py * 100) / 100, z: pz };
}

export function createSelectTool(): MapTool {
  let dragging: { kind: 'prop'; id: string } | { kind: 'waypoint'; group: string; index: number } | undefined;
  let moved = false;

  const finishDrag = (ctx: ToolContext) => {
    if (!dragging) return;
    ctx.camera.attachControl(ctx.canvas, true);
    if (moved) ctx.store.endGesture(false);
    else ctx.store.discardGesture();
    dragging = undefined;
  };

  return {
    id: 'select',
    label: 'Select / Move',
    deactivate(ctx) {
      finishDrag(ctx);
    },
    onPointerDown(ctx, x, y) {
      const pick = ctx.scene.pick(x, y);
      const meta = pick?.pickedMesh?.metadata as
        | { propId?: string; zoneId?: string; waypoint?: { group: string; index: number } }
        | undefined;

      if (meta?.waypoint) {
        ctx.store.select({ kind: 'waypoint', ...meta.waypoint });
        dragging = { kind: 'waypoint', ...meta.waypoint };
        moved = false;
        ctx.store.beginGesture();
        ctx.camera.detachControl();
        return;
      }
      if (meta?.propId) {
        ctx.store.select({ kind: 'prop', id: meta.propId });
        dragging = { kind: 'prop', id: meta.propId };
        moved = false;
        ctx.store.beginGesture();
        ctx.camera.detachControl();
        return;
      }
      if (meta?.zoneId) {
        ctx.store.select({ kind: 'zone', id: meta.zoneId });
        return;
      }
      ctx.store.select(undefined);
    },
    onPointerMove(ctx, x, y) {
      if (!dragging) return;
      const pt = pickGroundPoint(ctx, x, y);
      if (!pt) return;
      moved = true;
      const target = dragging;
      ctx.store.mutateGesture((draft) => {
        if (target.kind === 'prop') {
          const prop = draft.props.find((p) => p.id === target.id);
          if (!prop) return;
          prop.pos.x = pt.x;
          prop.pos.z = pt.z;
          if (ctx.snapToGround) prop.pos.y = pt.y;
          const node = ctx.getRenderer()?.getPropNode(prop.id);
          node?.position.set(prop.pos.x, prop.pos.y, prop.pos.z);
        } else {
          const list = draft.waypoints?.[target.group];
          const wp = list?.[target.index];
          if (wp) {
            wp.x = pt.x;
            wp.y = pt.y;
            wp.z = pt.z;
          }
        }
      });
    },
    onPointerUp(ctx) {
      finishDrag(ctx);
    },
  };
}

export function createPlacePropTool(): MapTool {
  return {
    id: 'place',
    label: 'Place Prop',
    deactivate(ctx) {
      ctx.overlay.setGhost(undefined, ctx.store.snapshot.catalog);
    },
    onPointerMove(ctx, x, y) {
      const pt = pickGroundPoint(ctx, x, y);
      ctx.overlay.setGhost(pt ? ctx.activeArchetype : undefined, ctx.store.snapshot.catalog, pt);
    },
    onPointerDown(ctx, x, y) {
      const pt = pickGroundPoint(ctx, x, y);
      if (!pt || !ctx.activeArchetype) return;
      ctx.store.addProp(ctx.activeArchetype, pt);
    },
  };
}

export function createSculptTool(): MapTool {
  let sculpting = false;
  let targetY = 0;
  let lastX = 0;
  let lastZ = 0;
  let lastTime = 0;

  const pickTerrainPoint = (ctx: ToolContext, x: number, y: number): Vec3 | undefined => {
    const renderer = ctx.getRenderer();
    if (!renderer) return undefined;
    const pick = ctx.scene.pick(x, y, (m: AbstractMesh) => m === renderer.ground);
    return pick?.hit && pick.pickedPoint
      ? { x: pick.pickedPoint.x, y: pick.pickedPoint.y, z: pick.pickedPoint.z }
      : undefined;
  };

  const applyDab = (ctx: ToolContext, pt: Vec3, shiftKey: boolean) => {
    const renderer = ctx.getRenderer();
    const { map } = ctx.store.snapshot;
    if (!renderer || map.terrain.kind !== 'heightfield') return;

    const op: SculptBrushOp = shiftKey
      ? ctx.sculptOp === 'raise'
        ? 'lower'
        : ctx.sculptOp === 'lower'
          ? 'raise'
          : ctx.sculptOp
      : ctx.sculptOp;

    ctx.store.mutateGesture((draft) => {
      if (draft.terrain.kind !== 'heightfield') return;
      applyBrushStroke(
        draft.terrain,
        pt.x,
        pt.z,
        op,
        ctx.brushRadius,
        ctx.brushStrength,
        targetY,
        draft.bounds.min.y,
        draft.bounds.max.y,
      );
      renderer.updateTerrainHeights(draft.terrain);
    });
    ctx.overlay.setBrushRing(pt, ctx.brushRadius, ctx.store.snapshot.map.terrain);
  };

  return {
    id: 'sculpt',
    label: 'Sculpt',
    activate(ctx) {
      if (ctx.store.snapshot.map.terrain.kind === 'flat') {
        ctx.setStatus('Map is flat — convert to heightfield in the panel to sculpt');
      }
    },
    deactivate(ctx) {
      if (sculpting) {
        ctx.camera.attachControl(ctx.canvas, true);
        ctx.store.endGesture(false);
        sculpting = false;
      }
      ctx.overlay.setBrushRing();
      ctx.setStatus('');
    },
    onPointerDown(ctx, x, y, shiftKey) {
      if (ctx.store.snapshot.map.terrain.kind !== 'heightfield') return;
      const pt = pickTerrainPoint(ctx, x, y);
      if (!pt) return;
      sculpting = true;
      targetY = pt.y;
      lastX = pt.x;
      lastZ = pt.z;
      lastTime = performance.now();
      ctx.camera.detachControl();
      ctx.store.beginGesture();
      applyDab(ctx, pt, shiftKey);
    },
    onPointerMove(ctx, x, y, shiftKey) {
      const { terrain } = ctx.store.snapshot.map;
      if (terrain.kind !== 'heightfield') {
        ctx.overlay.setBrushRing();
        return;
      }
      const pt = pickTerrainPoint(ctx, x, y);
      ctx.overlay.setBrushRing(pt, ctx.brushRadius, terrain);
      if (!sculpting || !pt) return;
      const now = performance.now();
      const moved = Math.hypot(pt.x - lastX, pt.z - lastZ);
      if (moved < terrain.cellSize * 0.2 && now - lastTime < 45) return;
      lastX = pt.x;
      lastZ = pt.z;
      lastTime = now;
      applyDab(ctx, pt, shiftKey);
    },
    onPointerUp(ctx) {
      if (!sculpting) return;
      sculpting = false;
      ctx.camera.attachControl(ctx.canvas, true);
      ctx.store.endGesture(false);
    },
  };
}

function applyBrushStroke(
  terrain: Extract<TerrainDef, { kind: 'heightfield' }>,
  cx: number,
  cz: number,
  op: SculptBrushOp,
  radius: number,
  strength: number,
  targetY: number,
  minY: number,
  maxY: number,
): void {
  const { originX, originZ, cellSize, cols, rows, heights } = terrain;
  const minCol = Math.max(0, Math.floor((cx - radius - originX) / cellSize));
  const maxCol = Math.min(cols - 1, Math.ceil((cx + radius - originX) / cellSize));
  const minRow = Math.max(0, Math.floor((cz - radius - originZ) / cellSize));
  const maxRow = Math.min(rows - 1, Math.ceil((cz + radius - originZ) / cellSize));
  const r2 = radius * radius;
  const source = op === 'smooth' ? [...heights] : undefined;

  for (let rz = minRow; rz <= maxRow; rz++) {
    const wz = originZ + rz * cellSize;
    const dz = wz - cz;
    for (let col = minCol; col <= maxCol; col++) {
      const wx = originX + col * cellSize;
      const dx = wx - cx;
      const d2 = dx * dx + dz * dz;
      if (d2 > r2) continue;

      const t = 1 - d2 / r2;
      const falloff = t * t;
      const idx = rz * cols + col;
      const cur = heights[idx] ?? 0;

      let next = cur;
      if (op === 'raise') {
        next = cur + falloff * strength * 0.22;
      } else if (op === 'lower') {
        next = cur - falloff * strength * 0.22;
      } else if (op === 'flatten') {
        const blend = Math.min(1, falloff * strength * 0.35);
        next = cur + (targetY - cur) * blend;
      } else if (source) {
        let sum = 0;
        let count = 0;
        for (let oz = -1; oz <= 1; oz++) {
          const nrz = rz + oz;
          if (nrz < 0 || nrz >= rows) continue;
          for (let ox = -1; ox <= 1; ox++) {
            const ncol = col + ox;
            if (ncol < 0 || ncol >= cols) continue;
            sum += source[nrz * cols + ncol] ?? 0;
            count++;
          }
        }
        const avg = count > 0 ? sum / count : cur;
        const blend = Math.min(1, falloff * strength * 0.45);
        next = cur + (avg - cur) * blend;
      }

      heights[idx] = Math.max(minY, Math.min(maxY, next));
    }
  }
}

export function createZoneTool(): MapTool {
  return {
    id: 'zone',
    label: 'Add Zone',
    onPointerDown(ctx, x, y) {
      const pt = pickGroundPoint(ctx, x, y);
      if (!pt) return;
      const kind = ctx.activeZoneKind;
      if (ctx.activeZoneShape === 'cylinder') {
        ctx.store.addZone({
          kind,
          shape: { kind: 'cylinder', base: pt, radius: 2.5, height: 3 },
        });
      } else {
        ctx.store.addZone({
          kind,
          shape: {
            kind: 'box',
            min: { x: pt.x - 2, y: pt.y - 0.5, z: pt.z - 2 },
            max: { x: pt.x + 2, y: pt.y + 2.5, z: pt.z + 2 },
          },
        });
      }
    },
  };
}

export function createWaypointTool(): MapTool {
  return {
    id: 'waypoint',
    label: 'Waypoint',
    onPointerDown(ctx, x, y) {
      const pt = pickGroundPoint(ctx, x, y);
      if (!pt) return;
      ctx.store.addWaypoint(ctx.activeWaypointGroup || 'patrol-1', pt);
    },
  };
}

export function createTestQueryTool(): MapTool {
  let pointA: Vec3 | undefined;
  let pointB: Vec3 | undefined;

  return {
    id: 'test',
    label: 'Test Path/LOS',
    activate(ctx) {
      ctx.setStatus('Click point A, then point B to test pathfinding & LOS');
    },
    deactivate(ctx) {
      pointA = undefined;
      pointB = undefined;
      ctx.overlay.showTestResult();
      ctx.setStatus('');
    },
    onPointerDown(ctx, x, y) {
      const renderer = ctx.getRenderer();
      if (!renderer) return;
      const pick = ctx.scene.pick(x, y, (m) => renderer.isWalkable(m));
      if (!pick?.hit || !pick.pickedPoint) return;
      const pt: Vec3 = {
        x: Math.round(pick.pickedPoint.x * 100) / 100,
        y: Math.round(pick.pickedPoint.y * 100) / 100,
        z: Math.round(pick.pickedPoint.z * 100) / 100,
      };

      if (!pointA || pointB) {
        pointA = pt;
        pointB = undefined;
        ctx.overlay.showTestResult(pointA);
        ctx.setStatus(`A=(${pt.x}, ${pt.y}, ${pt.z}) — click point B`);
        return;
      }

      pointB = pt;
      const world = ctx.store.snapshot.world;
      const path = world.findPath(pointA, pointB, DEFAULT_UNIT_RADIUS, DEFAULT_UNIT_HEIGHT);
      const obs = unitToVolume({ id: 'test-a', position: pointA });
      const tgt = unitToVolume({ id: 'test-b', position: pointB });
      const los = world.checkLos(obs, tgt);
      ctx.overlay.showTestResult(pointA, pointB, path, los);

      const pathText = path.reachable ? `Path ${path.length.toFixed(1)}m (${path.points.length} pts)` : 'Path blocked';
      const losText = los.clear
        ? `LOS ${Math.round(los.visibility * 100)}%`
        : `LOS blocked (${los.blockedBy?.propId ?? 'terrain'})`;
      ctx.setStatus(`${pathText} · ${losText}`);
    },
  };
}
