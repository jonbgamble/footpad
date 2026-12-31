# Shared Map Architecture

Design notes for the map representation shared between the gameplay shard (`ts/shard`), browser client (`ts/client`), and pure shared core (`ts/lib`).

## Package Boundaries

- **`ts/lib`** — Pure TypeScript; zero Babylon, DOM, or Node dependencies. Owns wire protocol, manifest/map loaders, `MapDef` / collider schemas, and `TacticalWorld` spatial queries (ground sampling, raycasts, LOS, collision, pathfinding).
- **`ts/shard`** — Depends on `ts/lib`. Owns `ShardServer`, maneuver/interrupt resolution, AI, Node transport, and `shard.worker.ts` so the browser Web Worker runs the same shard for single-player.
- **`ts/client`** — Depends on `ts/lib` + Babylon.js (never `ts/shard`). Self-contained, embeddable game client (`mountClient`) that renders `MapDef` visuals and queries `TacticalWorld` locally for lag-free planning previews.
- **`ts/editor`** — Depends on `ts/client` + `ts/lib` + Babylon.js. Browser authoring & dev workspace (`sandbox/`, `maps/`, etc.) that embeds `mountClient` or mounts dedicated authoring tools.

## Core Principles

### 1. Tactical Geometry vs. Render Geometry

The server never loads `.glb` render meshes. Each `PropArchetype` defines:

- An optional `renderMesh` reference (client only; when omitted, `MapRenderer` falls back to shaded collider primitives).
- One or more lightweight **tactical colliders** (`box`, `cylinder`, or low-poly indexed `mesh`) tagged with a `TacticalLayer` bitmask and optional `SurfaceKind`.

Layer bitmasks decouple movement, vision, projectiles, and walkability (with per-collider `solidity` in `(0, 1]` attenuating multi-ray LOS and projectile exposure instead of discrete low/high cover flags):

- `MOVE` — blocks unit cylinders (walls, trunks, fences, deep water).
- `LOS` — blocks or attenuates sight rays (walls, hedges, canopy, planks, smoke; _not_ iron bars).
- `PROJECTILE` — blocks or attenuates arrows/bolts/thrown items (walls, trunks, crates; _not_ bushes).
- `WALKABLE` — valid standing surface (bridges, planks, stairs, upper floors).

### 2. Continuous Free Movement

Units occupy continuous `Vec3` positions and are modeled as vertical cylinders (`UnitVolume`: `pos`, `radius`, `height`, `eyeHeight`). Stances (standing, crouched) adjust `height` and `eyeHeight`.

Pathfinding and movement validation live behind `TacticalWorld.findPath` and `canStandAt` using continuous `Vec3` waypoints rather than tile coordinates. `checkLos` casts multi-point sight rays (head, chest, shoulders) from the observer's eye height, returning both `clear` and a `[0, 1]` visibility fraction.

### 3. Elevation & Multi-Level Verticality (Deferred with accomodations)

The schema and query API support 3D elevation from day one so multi-story interiors, bridges, and planks can be added incrementally without rewriting callers:

- **Base terrain** is either a flat plane or a 2D heightfield (`Float32Array` / quantized `Int16` on the wire) with bilinear height and normal sampling.
- **Elevated walkways, planks, and upper floors** are ordinary prop colliders with `WALKABLE` (plus `LOS` / `PROJECTILE` as appropriate—standing on a plank naturally blocks LOS from guards below).
- **`sampleGround(x, z, yHint)`** returns the highest walkable surface at or below `yHint + stepHeight`, cleanly disambiguating stacked floors.
- **Phased rollout:**
  1. _Phase 1 (implemented):_ Flat/heightfield terrain, 3D raycasts and LOS, and single-layer continuous A\* + string-pulling pathfinding.
  2. _Phase 2:_ Upgrade `findPath` internals to a multi-layer navmesh / layered waypoint graph for stairs, ladders, and overlapping decks—no changes to `MapDef`, `TacticalWorld`, `ts/shard`, or `ts/client`.

### 4. Spatial Indexing & Dynamic Obstacles

`MapDef` is an immutable, serializable definition compiled identically by client and server into a `TacticalWorld`:

- **Static colliders** are pre-transformed into world space with world AABBs once at load (linear AABB-filtered scan today; drop in a pure-TS BVH behind the same interface once prop counts grow).
- **Dynamic props** (doors, gates, destructible crates, smoke volumes) live in a separate mutable map queried alongside static colliders, so toggling a door or spawning smoke never rebuilds static structures.

### 5. Authoring, Asset Layout & Procedural Composition

- **Asset split:** Environment prop meshes, textures, and consolidated animated props follow the flat naming and layout in `assets/README.md` (`www/{mesh,tex,bundles}/`). Shared runtime map definitions and prop catalogs live under `www/maps/` so both client (hashed HTTP) and Node shard (disk) read the same source of truth.
- **Prefabs / chunks:** Reusable local-space bundles of props and zones (`MapPrefabDef`) can be stamped into a `MapDef` with an offset and rotation for future procedural job assembly. At runtime, `TacticalWorld` only ever sees a flat `MapDef`.

### 6. Wire Format

Never transmit compiled spatial indexes (BVHs, nav structures) over the network—both sides compile locally from the same inputs:

- **Prop catalog:** Static hashed asset loaded once by client and shard.
- **Hand-authored maps:** Send `{ mapId, dynamicState }` over the wire; both sides load the same hashed map file.
- **Procedural maps (future):** Send `{ generatorVersion, seed, params }` (if deterministic in `ts/lib`) or `MapDef` JSON + quantized `Int16` heightfield.
- **Per-turn / maneuver deltas:** Only `MapDynamicState` diffs (toggled doors, destroyed props, spawned smoke/traps) and unit state updates.
