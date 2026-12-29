/**
 * THROW-AWAY DEV MAP: temporary PropCatalog + hand-built MapDef for exercising
 * TacticalWorld (terrain heightfield, LOS, cover, continuous pathfinding, and
 * elevated walkable planks) before real JSON maps under www/maps/ exist.
 *
 * Delete this file and its references in client.main.ts / client.shard.worker.ts
 * once real map loading lands.
 */
import { TacticalLayer, type MapDef, type PropCatalog } from './map';

const SOLID = TacticalLayer.MOVE | TacticalLayer.LOS | TacticalLayer.PROJECTILE;

export const DEV_PROP_CATALOG: PropCatalog = {
  'tree-oak': {
    id: 'tree-oak',
    colliders: [
      {
        shape: { kind: 'cylinder', base: { x: 0, y: 0, z: 0 }, radius: 0.45, height: 3.2 },
        layers: SOLID | TacticalLayer.COVER_HIGH,
        surface: 'wood',
      },
      {
        // Canopy blocks LOS overhead without blocking ground movement or low arrows.
        shape: { kind: 'cylinder', base: { x: 0, y: 2.5, z: 0 }, radius: 2.1, height: 2.3 },
        layers: TacticalLayer.LOS,
        surface: 'grass',
      },
    ],
  },
  bush: {
    id: 'bush',
    colliders: [
      {
        // Blocks LOS only: units can step through and arrows pierce it.
        shape: { kind: 'cylinder', base: { x: 0, y: 0, z: 0 }, radius: 1.15, height: 1.5 },
        layers: TacticalLayer.LOS,
        surface: 'grass',
      },
    ],
  },
  'stone-wall': {
    id: 'stone-wall',
    colliders: [
      {
        shape: { kind: 'box', center: { x: 0, y: 1.2, z: 0 }, halfExtents: { x: 3.0, y: 1.2, z: 0.3 } },
        layers: SOLID | TacticalLayer.COVER_HIGH,
        surface: 'stone',
      },
    ],
  },
  'low-crate': {
    id: 'low-crate',
    colliders: [
      {
        // Low cover: blocks movement & low shots, does NOT block standing eye-level LOS.
        shape: { kind: 'box', center: { x: 0, y: 0.45, z: 0 }, halfExtents: { x: 0.7, y: 0.45, z: 0.7 } },
        layers: TacticalLayer.MOVE | TacticalLayer.PROJECTILE | TacticalLayer.COVER_LOW | TacticalLayer.WALKABLE,
        surface: 'wood',
      },
    ],
  },
  'plank-bridge': {
    id: 'plank-bridge',
    colliders: [
      {
        // Elevated walkable plank: blocks LOS from guards directly below.
        shape: { kind: 'box', center: { x: 0, y: 2.35, z: 0 }, halfExtents: { x: 3.2, y: 0.12, z: 0.85 } },
        layers: TacticalLayer.WALKABLE | TacticalLayer.LOS | TacticalLayer.PROJECTILE,
        surface: 'wood',
      },
      {
        shape: { kind: 'cylinder', base: { x: -2.9, y: 0, z: 0 }, radius: 0.16, height: 2.25 },
        layers: SOLID,
        surface: 'wood',
      },
      {
        shape: { kind: 'cylinder', base: { x: 2.9, y: 0, z: 0 }, radius: 0.16, height: 2.25 },
        layers: SOLID,
        surface: 'wood',
      },
    ],
  },
  'iron-gate': {
    id: 'iron-gate',
    colliders: [
      {
        // See-through iron bars: blocks movement & projectiles, NOT line of sight.
        shape: { kind: 'box', center: { x: 0, y: 1.25, z: 0 }, halfExtents: { x: 1.5, y: 1.25, z: 0.12 } },
        layers: TacticalLayer.MOVE | TacticalLayer.PROJECTILE,
        surface: 'stone',
      },
    ],
  },
};

function buildDevHeights(cols: number, rows: number, originX: number, originZ: number, cellSize: number): number[] {
  const heights = new Array<number>(cols * rows).fill(0);
  for (let rz = 0; rz < rows; rz++) {
    const z = originZ + rz * cellSize;
    for (let cx = 0; cx < cols; cx++) {
      const x = originX + cx * cellSize;
      // Gentle 2.2m hill centered around (10, 9) for elevation testing.
      const dx = (x - 10) / 7.5;
      const dz = (z - 9) / 7.5;
      const d2 = dx * dx + dz * dz;
      heights[rz * cols + cx] = d2 < 1 ? Math.round(Math.pow(1 - d2, 2) * 2.2 * 100) / 100 : 0;
    }
  }
  return heights;
}

const COLS = 21;
const ROWS = 21;
const CELL = 2;
const ORIGIN = -20;

export const DEV_TEST_MAP: MapDef = {
  id: 'dev-clearing',
  version: 1,
  bounds: { min: { x: -20, y: -1, z: -20 }, max: { x: 20, y: 10, z: 20 } },
  terrain: {
    kind: 'heightfield',
    originX: ORIGIN,
    originZ: ORIGIN,
    cellSize: CELL,
    cols: COLS,
    rows: ROWS,
    heights: buildDevHeights(COLS, ROWS, ORIGIN, ORIGIN, CELL),
    defaultSurface: 'grass',
  },
  props: [
    { id: 'wall-center', archetype: 'stone-wall', pos: { x: 0, y: 0, z: 2.5 }, rotY: 0.12 },
    { id: 'tree-west', archetype: 'tree-oak', pos: { x: -5.5, y: 0, z: 1.5 } },
    { id: 'bush-west', archetype: 'bush', pos: { x: -3.2, y: 0, z: 0.8 } },
    { id: 'crate-east', archetype: 'low-crate', pos: { x: 4.5, y: 0, z: -1.5 }, rotY: 0.35 },
    { id: 'plank-north', archetype: 'plank-bridge', pos: { x: 0, y: 0, z: -5.5 } },
    { id: 'gate-east', archetype: 'iron-gate', pos: { x: 6.5, y: 0, z: 2.5 }, rotY: Math.PI / 2, dynamic: true },
    { id: 'tree-hill', archetype: 'tree-oak', pos: { x: 11, y: 2.1, z: 10 } },
  ],
  zones: [
    {
      id: 'deploy-south',
      kind: 'deploy',
      shape: { kind: 'box', min: { x: -6, y: -1, z: -3 }, max: { x: 6, y: 3, z: 1 } },
    },
    {
      id: 'shadow-tree',
      kind: 'shadow',
      shape: { kind: 'cylinder', base: { x: -5.5, y: 0, z: 1.5 }, radius: 2.5, height: 3 },
    },
  ],
};
