import type { MapDef, PropCatalog, PropInstance, TerrainDef, ZoneDef } from 'lib/map';
import type { Vec3 } from 'lib/protocol';
import { createTacticalWorld } from 'lib/tacticalWorld';
import type { TacticalWorld } from 'lib/world';

const MAX_HISTORY = 50;

// Note: 'zone' and 'waypoint' selection branches are retained for the upcoming encounter/mission editor mode.
export type EditorSelection =
  | { kind: 'prop'; id: string }
  | { kind: 'zone'; id: string }
  | { kind: 'waypoint'; group: string; index: number }
  | undefined;

export interface MapSnapshot {
  map: MapDef;
  catalog: PropCatalog;
  world: TacticalWorld;
  selection: EditorSelection;
  dirty: boolean;
  canUndo: boolean;
  canRedo: boolean;
}

export type StoreChange = 'full' | 'overlay' | 'selection' | 'gesture';

type Listener = (snap: MapSnapshot, change: StoreChange) => void;

export function createBlankMap(
  id = 'new-map',
  width = 40,
  depth = 40,
  terrainKind: TerrainDef['kind'] = 'flat',
  cellSize = 2,
): MapDef {
  const hw = width / 2;
  const hd = depth / 2;
  const terrain: TerrainDef =
    terrainKind === 'heightfield'
      ? {
          kind: 'heightfield',
          originX: -hw,
          originZ: -hd,
          cellSize,
          cols: Math.max(2, Math.floor(width / cellSize) + 1),
          rows: Math.max(2, Math.floor(depth / cellSize) + 1),
          heights: new Float32Array(
            Math.max(2, Math.floor(width / cellSize) + 1) *
              Math.max(2, Math.floor(depth / cellSize) + 1),
          ),
          defaultSurface: 'grass',
        }
      : { kind: 'flat', width, depth, y: 0, surface: 'grass' };

  return {
    id,
    version: 1,
    bounds: { min: { x: -hw, y: -1, z: -hd }, max: { x: hw, y: 12, z: hd } },
    terrain,
    props: [],
    zones: [],
  };
}

export class MapStore {
  private map: MapDef;
  private catalog: PropCatalog;
  private world: TacticalWorld;
  private selection: EditorSelection;
  private dirty = false;
  private undoStack: MapDef[] = [];
  private redoStack: MapDef[] = [];
  private gestureBaseline?: MapDef;
  private readonly listeners = new Set<Listener>();

  constructor(initialMap: MapDef, initialCatalog: PropCatalog) {
    this.map = cloneMap(initialMap);
    this.catalog = initialCatalog;
    this.world = createTacticalWorld(this.map, this.catalog);
  }

  get snapshot(): MapSnapshot {
    return {
      map: this.map,
      catalog: this.catalog,
      world: this.world,
      selection: this.selection,
      dirty: this.dirty,
      canUndo: this.undoStack.length > 0,
      canRedo: this.redoStack.length > 0,
    };
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    listener(this.snapshot, 'full');
    return () => this.listeners.delete(listener);
  }

  select(selection: EditorSelection): void {
    this.selection = selection;
    this.emit('selection');
  }

  loadMap(next: MapDef): void {
    this.map = cloneMap(next);
    this.world = createTacticalWorld(this.map, this.catalog);
    this.selection = undefined;
    this.gestureBaseline = undefined;
    this.undoStack = [];
    this.redoStack = [];
    this.dirty = false;
    this.emit('full');
  }

  setCatalog(catalog: PropCatalog): void {
    this.catalog = catalog;
    this.world = createTacticalWorld(this.map, this.catalog);
    this.emit('full');
  }

  markSaved(): void {
    this.dirty = false;
    this.emit('selection');
  }

  commit(
    mutator: (draft: MapDef) => void,
    rebuildMap = true,
    nextSelection?: EditorSelection | null,
  ): void {
    const prev = cloneMap(this.map);
    mutator(this.map);
    if (nextSelection !== undefined) {
      this.selection = nextSelection ?? undefined;
    }
    this.pushUndo(prev);
    this.redoStack = [];
    this.dirty = true;
    this.world = createTacticalWorld(this.map, this.catalog);
    this.emit(rebuildMap ? 'full' : 'overlay');
  }

  beginGesture(): void {
    this.gestureBaseline = cloneMap(this.map);
  }

  mutateGesture(mutator: (draft: MapDef) => void): void {
    mutator(this.map);
    this.dirty = true;
    this.emit('gesture');
  }

  discardGesture(): void {
    this.gestureBaseline = undefined;
  }

  endGesture(rebuildMap = false): void {
    if (!this.gestureBaseline) return;
    const baseline = this.gestureBaseline;
    this.gestureBaseline = undefined;
    this.pushUndo(baseline);
    this.redoStack = [];
    this.world = createTacticalWorld(this.map, this.catalog);
    this.emit(rebuildMap ? 'full' : 'overlay');
  }

  cancelGesture(): void {
    if (!this.gestureBaseline) return;
    this.map = this.gestureBaseline;
    this.gestureBaseline = undefined;
    this.world = createTacticalWorld(this.map, this.catalog);
    this.emit('full');
  }

  undo(): void {
    const prev = this.undoStack.pop();
    if (!prev) return;
    this.redoStack.push(cloneMap(this.map));
    this.map = prev;
    this.selection = reconcileSelection(this.selection, this.map);
    this.world = createTacticalWorld(this.map, this.catalog);
    this.dirty = true;
    this.emit('full');
  }

  redo(): void {
    const next = this.redoStack.pop();
    if (!next) return;
    this.undoStack.push(cloneMap(this.map));
    this.map = next;
    this.selection = reconcileSelection(this.selection, this.map);
    this.world = createTacticalWorld(this.map, this.catalog);
    this.dirty = true;
    this.emit('full');
  }

  addProp(archetype: string, pos: Vec3): PropInstance {
    const id = nextUniqueId(
      archetype,
      this.map.props.map((p) => p.id),
    );
    const prop: PropInstance = { id, archetype, pos: { ...pos } };
    this.commit(
      (d) => {
        d.props.push(prop);
      },
      true,
      { kind: 'prop', id },
    );
    return prop;
  }

  // PARKED FOR ENCOUNTER EDITOR: move zone & waypoint mutation hooks into encounter mode when ready.
  addZone(zone: Omit<ZoneDef, 'id'> & { id?: string }): ZoneDef {
    const id =
      zone.id && !this.map.zones.some((z) => z.id === zone.id)
        ? zone.id
        : nextUniqueId(
            zone.kind,
            this.map.zones.map((z) => z.id),
          );
    const created: ZoneDef = { ...zone, id };
    this.commit(
      (d) => {
        d.zones.push(created);
      },
      false,
      { kind: 'zone', id },
    );
    return created;
  }

  addWaypoint(group: string, pos: Vec3): void {
    let idx = 0;
    this.commit((d) => {
      d.waypoints ??= {};
      const list = (d.waypoints[group] ??= []);
      idx = list.length;
      list.push({ ...pos });
      this.selection = { kind: 'waypoint', group, index: idx };
    }, false);
  }

  deleteSelection(): boolean {
    const sel = this.selection;
    if (!sel) return false;
    if (sel.kind === 'prop') {
      this.commit(
        (d) => {
          d.props = d.props.filter((p) => p.id !== sel.id);
        },
        true,
        null,
      );
    } else if (sel.kind === 'zone') {
      this.commit(
        (d) => {
          d.zones = d.zones.filter((z) => z.id !== sel.id);
        },
        false,
        null,
      );
    } else if (sel.kind === 'waypoint') {
      this.commit(
        (d) => {
          const list = d.waypoints?.[sel.group];
          if (!list) return;
          list.splice(sel.index, 1);
          if (list.length === 0 && d.waypoints) delete d.waypoints[sel.group];
        },
        false,
        null,
      );
    }
    return true;
  }

  convertToHeightfield(cellSize = 2): void {
    if (this.map.terrain.kind === 'heightfield') return;
    const flat = this.map.terrain;
    const cols = Math.max(2, Math.round(flat.width / cellSize) + 1);
    const rows = Math.max(2, Math.round(flat.depth / cellSize) + 1);
    const baseY = flat.y ?? 0;
    this.commit((d) => {
      d.terrain = {
        kind: 'heightfield',
        originX: -((cols - 1) * cellSize) / 2,
        originZ: -((rows - 1) * cellSize) / 2,
        cellSize,
        cols,
        rows,
        heights: new Float32Array(cols * rows).fill(baseY),
        defaultSurface: flat.surface ?? 'grass',
      };
    });
  }

  snapPropToGround(propId: string): void {
    const cur = this.map.props.find((p) => p.id === propId);
    if (!cur) return;
    const g =
      this.world.sampleGround(cur.pos.x, cur.pos.z, cur.pos.y + 0.5, propId) ??
      this.world.sampleGround(cur.pos.x, cur.pos.z, undefined, propId);
    if (!g) return;
    this.commit((d) => {
      const target = d.props.find((p) => p.id === propId);
      if (target) target.pos.y = Math.round(g.y * 100) / 100;
    });
  }

  snapAllPropsToGround(): void {
    this.commit((d) => {
      const w = createTacticalWorld(d, this.catalog);
      for (const prop of d.props) {
        const g =
          w.sampleGround(prop.pos.x, prop.pos.z, prop.pos.y + 0.5, prop.id) ??
          w.sampleGround(prop.pos.x, prop.pos.z, undefined, prop.id);
        if (g) prop.pos.y = Math.round(g.y * 100) / 100;
      }
    });
  }

  private pushUndo(snapshot: MapDef): void {
    this.undoStack.push(snapshot);
    if (this.undoStack.length > MAX_HISTORY) this.undoStack.shift();
  }

  private emit(change: StoreChange): void {
    const snap = this.snapshot;
    for (const listener of this.listeners) listener(snap, change);
  }
}

function cloneMap(map: MapDef): MapDef {
  const terrain: TerrainDef =
    map.terrain.kind === 'heightfield'
      ? { ...map.terrain, heights: new Float32Array(map.terrain.heights) }
      : { ...map.terrain };
  return {
    id: map.id,
    version: map.version,
    bounds: { min: { ...map.bounds.min }, max: { ...map.bounds.max } },
    terrain,
    props: map.props.map((p) => ({
      ...p,
      pos: { ...p.pos },
      ...(p.scale ? { scale: { ...p.scale } } : {}),
    })),
    zones: map.zones.map((z) => ({
      ...z,
      shape:
        z.shape.kind === 'box'
          ? { kind: 'box', min: { ...z.shape.min }, max: { ...z.shape.max } }
          : z.shape.kind === 'cylinder'
            ? { kind: 'cylinder', base: { ...z.shape.base }, radius: z.shape.radius, height: z.shape.height }
            : {
                kind: 'polygon',
                minY: z.shape.minY,
                maxY: z.shape.maxY,
                points: z.shape.points.map((pt) => ({ ...pt })),
              },
      ...(z.tags ? { tags: [...z.tags] } : {}),
    })),
    ...(map.waypoints
      ? {
          waypoints: Object.fromEntries(
            Object.entries(map.waypoints).map(([k, pts]) => [k, pts.map((p) => ({ ...p }))]),
          ),
        }
      : {}),
  };
}

function nextUniqueId(base: string, existing: readonly string[]): string {
  const used = new Set(existing);
  let i = 1;
  while (used.has(`${base}-${i}`)) i++;
  return `${base}-${i}`;
}

function reconcileSelection(sel: EditorSelection, map: MapDef): EditorSelection {
  if (!sel) return undefined;
  if (sel.kind === 'prop') return map.props.some((p) => p.id === sel.id) ? sel : undefined;
  if (sel.kind === 'zone') return map.zones.some((z) => z.id === sel.id) ? sel : undefined;
  const pts = map.waypoints?.[sel.group];
  return pts && sel.index < pts.length ? sel : undefined;
}
