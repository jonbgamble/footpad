# Props

Conventions for static and animated environment props in Footpad. See the other markdowns in `assets/` for directory layout, naming, and tactical map/collider schemas.

## 1. Runtime Format

- **Static props:** Mesh-only `.glb` under `www/mesh/` with external `.webp` textures under `www/tex/` (meters, Y-up, +Z forward).
- **Animated props:** Consolidated `.glb` under `www/bundles/` (`prop.<name>.mesh-anim.glb` or `prop.<name>.mesh-anim-tex.glb`). Keep bespoke prop animations (sway, spin, crumble, open/close) embedded rather than splitting into `anim/`, since props rarely share retargetable skeletons.
- **Colliders:** Author lightweight `COL_*` sub-meshes offline and strip them from the visual `.glb` during conversion into indexed `ColliderShape` mesh data for `TacticalWorld`.

## 2. Authoring / Generation Workflows

_(Placeholder — no prop generation workflow has been standardized yet.)_

- Decide on source tooling (procedural Blender scripts, modular kits, or imported/AI meshes).
- Define decimation, UV/texture budgets, and `COL_*` collider generation steps.
- Document prop catalog registration and preview verification.
