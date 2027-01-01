"""Headless Blender asset pipeline for Footpad.

Converts .fbx / .glb / .gltf / .obj / .blend into normalized glTF 2.0 (.glb)
assets (meters, Y-up, +Z forward), extracts .webp textures, and exports
bone-region color-coded UV wireframe SVG templates.

Invoked via:
  node assets/bin/convert-asset.mjs <input> [--inspect] [--mesh [name]]
      [--anim [name]] [--uv-template [out.svg]] [--no-textures] [--embed-textures]
"""

import argparse
import os
import re
import sys
from pathlib import Path

import bpy
from mathutils import Vector

REPO_ROOT = Path(__file__).resolve().parents[2]
PUBLIC_DIR = REPO_ROOT / "www"


def parse_args():
    argv = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else []
    p = argparse.ArgumentParser(prog="convert-asset.mjs", epilog="Output names default to the input basename without its last extension.")
    p.add_argument("input", help="Source asset (.fbx, .glb, .gltf, .obj, .blend)")
    p.add_argument("--inspect", action="store_true", help="Print asset summary")
    p.add_argument("--mesh", "--character", nargs="?", const="", help="Export mesh to www/mesh/<name>.glb")
    p.add_argument("--anim", nargs="?", const="", help="Export rig-only animation to www/anim/<name>.glb")
    p.add_argument("--uv-template", nargs="?", const="", help="Export bone-colored UV wireframe SVG")
    p.add_argument("--no-textures", action="store_true", help="Skip extracting embedded textures to www/tex/")
    p.add_argument("--embed-textures", action="store_true", help="Keep textures embedded in exported mesh .glb")
    p.add_argument("--webp-quality", type=int, default=90, help="WebP quality 1-100 (default: 90)")
    args = p.parse_args(argv)
    stem = Path(args.input).stem
    if args.mesh == "":
        args.mesh = stem
    if args.anim == "":
        args.anim = stem
    if args.uv_template == "":
        args.uv_template = f"{stem}.svg"
    if not (args.inspect or args.mesh or args.anim or args.uv_template):
        p.error("Specify at least one of --inspect, --mesh, --anim, or --uv-template")
    return args


def load_scene(filepath: Path):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    ext = filepath.suffix.lower()
    src = str(filepath.resolve())
    if ext == ".fbx":
        bpy.ops.import_scene.fbx(filepath=src)
    elif ext in (".glb", ".gltf"):
        bpy.ops.import_scene.gltf(filepath=src)
    elif ext == ".obj":
        bpy.ops.wm.obj_import(filepath=src)
    elif ext == ".blend":
        bpy.ops.wm.open_mainfile(filepath=src)
    else:
        raise ValueError(f"Unsupported input format: {ext}")


def iter_action_fcurves(action):
    if hasattr(action, "layers"):
        for layer in action.layers:
            for strip in layer.strips:
                for bag in getattr(strip, "channelbags", ()):
                    yield from bag.fcurves
    elif hasattr(action, "fcurves"):
        yield from action.fcurves


def normalize_transforms(scale_action_locations: bool):
    """Apply object rotation & scale so exported glTF is strictly meters, unit scale."""
    arm_scales = {o.name: tuple(o.scale) for o in bpy.data.objects if o.type == "ARMATURE"}

    bpy.ops.object.select_all(action="DESELECT")
    for obj in bpy.data.objects:
        if obj.type in ("ARMATURE", "MESH", "EMPTY"):
            obj.select_set(True)
    if bpy.context.selected_objects:
        bpy.context.view_layer.objects.active = bpy.context.selected_objects[0]
        bpy.ops.object.transform_apply(location=False, rotation=True, scale=True)

    if not scale_action_locations or not arm_scales:
        return

    # Scale pose-bone location fcurves to match the applied armature scale.
    default_scale = next(iter(arm_scales.values()))
    if all(abs(s - 1.0) < 1e-5 for s in default_scale):
        return
    for action in bpy.data.actions:
        for fc in iter_action_fcurves(action):
            if fc.data_path.endswith(".location") and 0 <= fc.array_index < 3:
                factor = default_scale[fc.array_index]
                for kp in fc.keyframe_points:
                    kp.co.y *= factor
                    kp.handle_left.y *= factor
                    kp.handle_right.y *= factor


def world_bounds(obj):
    pts = [obj.matrix_world @ Vector(c) for c in obj.bound_box]
    lo = [min(p[i] for p in pts) for i in range(3)]
    hi = [max(p[i] for p in pts) for i in range(3)]
    return lo, hi


def print_inspection(filepath: Path):
    print(f"=== Inspect: {filepath} ===")
    for obj in bpy.data.objects:
        if obj.type == "MESH":
            m = obj.data
            lo, hi = world_bounds(obj)
            size = [round(hi[i] - lo[i], 3) for i in range(3)]
            tris = sum(len(p.vertices) - 2 for p in m.polygons)
            mats = [mt.name if mt else None for mt in m.materials]
            uvs = [u.name for u in m.uv_layers]
            print(
                f"  MESH     {obj.name} | verts={len(m.vertices)} tris={tris} "
                f"size(X,Y,Z_up)={size}m | uvs={uvs} | mats={mats}"
            )
        elif obj.type == "ARMATURE":
            bones = obj.data.bones
            mixamo = sum(1 for b in bones if b.name.startswith("mixamorig:"))
            hips = next((b for b in bones if b.name == "Hips" or b.name.endswith(":Hips")), None)
            hips_z = round((obj.matrix_world @ hips.head_local).z, 3) if hips else None
            print(
                f"  ARMATURE {obj.name} | bones={len(bones)} (mixamorig={mixamo}) "
                f"hips_height={hips_z}m | scale={[round(s, 4) for s in obj.scale]}"
            )
    if bpy.data.images:
        print("  IMAGES:")
        for im in bpy.data.images:
            if im.size[0] == 0:
                continue
            src = Path(im.filepath.replace("\\", "/")).name if im.filepath else im.name
            print(f"    - {src} ({im.size[0]}x{im.size[1]})")
    if bpy.data.actions:
        print("  ACTIONS:")
        for act in bpy.data.actions:
            f0, f1 = act.frame_range
            print(f"    - {act.name} (frames {f0:.0f}..{f1:.0f})")


def sanitize_stem(name: str) -> str:
    stem = Path(name.replace("\\", "/")).stem.lower()
    return re.sub(r"[^a-z0-9.-]+", "-", stem).strip(".-") or "tex"


def extract_textures_webp(source_path: Path, mesh_name: str, quality: int):
    tex_dir = PUBLIC_DIR / "tex"
    tex_dir.mkdir(parents=True, exist_ok=True)
    base = sanitize_stem(mesh_name.removesuffix(".mesh")) or sanitize_stem(source_path.stem)
    scene = bpy.context.scene
    scene.render.image_settings.file_format = "WEBP"
    scene.render.image_settings.quality = quality

    seen = set()
    for i, img in enumerate(bpy.data.images):
        if img.size[0] == 0 or img.size[1] == 0:
            continue
        raw_name = img.filepath if img.filepath else img.name
        part = sanitize_stem(raw_name)
        if part in ("texture", "tex", base):
            stem = base if i == 0 else f"{base}-{i}"
        elif part.startswith(f"{base}-"):
            stem = part
        else:
            stem = f"{base}-{part}"
        while stem in seen:
            stem = f"{stem}-{i}"
        seen.add(stem)

        out_path = tex_dir / f"{stem}.tex.webp"
        img.save_render(str(out_path), scene=scene) if img.source == "GENERATED" else save_image_webp(img, out_path, quality)
        kb = out_path.stat().st_size / 1024
        print(f"wrote {out_path.relative_to(REPO_ROOT)} ({kb:.1f} KB)")


def save_image_webp(img, out_path: Path, quality: int):
    prev_fmt = img.file_format
    prev_path = img.filepath_raw
    try:
        img.filepath_raw = str(out_path)
        img.file_format = "WEBP"
        bpy.context.scene.render.image_settings.file_format = "WEBP"
        bpy.context.scene.render.image_settings.quality = quality
        img.save()
    finally:
        img.file_format = prev_fmt
        img.filepath_raw = prev_path


def strip_material_images():
    """Keep clean material slots on meshes while removing baked image textures."""
    for mat in bpy.data.materials:
        if not mat.node_tree:
            continue
        nt = mat.node_tree
        for node in list(nt.nodes):
            if node.type == "TEX_IMAGE":
                nt.nodes.remove(node)


def export_mesh(filepath: Path, mesh_name: str, extract_tex: bool, embed_tex: bool, webp_quality: int):
    load_scene(filepath)
    if extract_tex:
        extract_textures_webp(filepath, mesh_name, webp_quality)

    # Remove animations and reset armatures to rest pose.
    for obj in bpy.data.objects:
        if obj.animation_data:
            obj.animation_data_clear()
        if obj.type == "ARMATURE":
            obj.data.pose_position = "REST"
    for act in list(bpy.data.actions):
        bpy.data.actions.remove(act)

    normalize_transforms(scale_action_locations=False)

    if not embed_tex:
        strip_material_images()

    out_path = PUBLIC_DIR / "mesh" / f"{mesh_name}.glb"
    out_path.parent.mkdir(parents=True, exist_ok=True)

    bpy.ops.export_scene.gltf(
        filepath=str(out_path),
        export_format="GLB",
        export_yup=True,
        export_animations=False,
        export_materials="EXPORT",
        export_image_format="WEBP" if embed_tex else "NONE",
        export_image_quality=webp_quality,
    )
    kb = out_path.stat().st_size / 1024
    print(f"wrote {out_path.relative_to(REPO_ROOT)} ({kb:.1f} KB)")


def export_animation(filepath: Path, anim_name: str):
    load_scene(filepath)
    if not bpy.data.actions:
        raise RuntimeError(f"Source asset contains no animation actions: {filepath}")

    # Strip all meshes so the clip is strictly rig + keyframes.
    for obj in list(bpy.data.objects):
        if obj.type != "ARMATURE":
            bpy.data.objects.remove(obj, do_unlink=True)

    normalize_transforms(scale_action_locations=True)

    # Keep primary action renamed to anim_name.
    primary = next(
        (o.animation_data.action for o in bpy.data.objects if o.animation_data and o.animation_data.action),
        bpy.data.actions[0],
    )
    primary.name = anim_name
    for act in list(bpy.data.actions):
        if act != primary:
            bpy.data.actions.remove(act)

    out_path = PUBLIC_DIR / "anim" / f"{anim_name}.glb"
    out_path.parent.mkdir(parents=True, exist_ok=True)

    bpy.ops.export_scene.gltf(
        filepath=str(out_path),
        export_format="GLB",
        export_yup=True,
        export_animations=True,
        export_animation_mode="ACTIVE_ACTIONS",
        export_materials="NONE",
        export_image_format="NONE",
    )
    kb = out_path.stat().st_size / 1024
    print(f"wrote {out_path.relative_to(REPO_ROOT)} ({kb:.1f} KB)")


def bone_region(name: str) -> str:
    n = name.lower()
    if any(k in n for k in ("head", "neck", "eye", "jaw", "face")):
        return "head"
    if any(k in n for k in ("upleg", "leg", "foot", "toe", "thigh", "calf", "shin", "ankle")):
        return "legs"
    if any(k in n for k in ("spine", "chest", "hips", "pelvis", "shoulder", "arm", "hand", "finger", "thumb", "clavicle")):
        return "torso"
    return "other"


REGION_COLORS = {
    "head": "#facc15",
    "torso": "#38bdf8",
    "legs": "#e879f9",
    "other": "#94a3b8",
}


def export_uv_template(filepath: Path, out_svg: Path, size: int = 1024):
    load_scene(filepath)
    paths_by_region = {k: [] for k in REGION_COLORS}

    for obj in bpy.data.objects:
        if obj.type != "MESH" or not obj.data.uv_layers.active:
            continue
        mesh = obj.data
        uv_data = mesh.uv_layers.active.data
        vg_names = [vg.name for vg in obj.vertex_groups]

        # Precompute dominant bone region per vertex.
        vert_region = ["other"] * len(mesh.vertices)
        if vg_names:
            for v in mesh.vertices:
                best_w, best_g = 0.0, None
                for g in v.groups:
                    if g.weight > best_w and g.group < len(vg_names):
                        best_w, best_g = g.weight, vg_names[g.group]
                if best_g:
                    vert_region[v.index] = bone_region(best_g)

        for poly in mesh.polygons:
            counts = {}
            for vi in poly.vertices:
                r = vert_region[vi]
                counts[r] = counts.get(r, 0) + 1
            region = max(counts, key=counts.get)
            pts = []
            for li in poly.loop_indices:
                u, v = uv_data[li].uv
                pts.append(f"{u * size:.1f},{(1.0 - v) * size:.1f}")
            paths_by_region[region].append("M" + "L".join(pts) + "Z")

    grid = []
    for i in range(1, 4):
        c = size * i / 4
        grid.append(f'<line x1="{c}" y1="0" x2="{c}" y2="{size}"/><line x1="0" y1="{c}" x2="{size}" y2="{c}"/>')

    layers = []
    for region, color in REGION_COLORS.items():
        if paths_by_region[region]:
            d = "".join(paths_by_region[region])
            layers.append(f'  <path d="{d}" fill="{color}" fill-opacity="0.12" stroke="{color}" stroke-width="0.6" stroke-opacity="0.85"/>')

    legend = (
        '<g font-family="monospace" font-size="14" transform="translate(12,24)">'
        '<rect x="-6" y="-16" width="215" height="92" rx="4" fill="#0f172a" fill-opacity="0.85"/>'
        '<text y="0" fill="#facc15">■ Head / Neck</text>'
        '<text y="20" fill="#38bdf8">■ Torso / Arms / Hips</text>'
        '<text y="40" fill="#e879f9">■ Legs / Feet</text>'
        '<text y="60" fill="#94a3b8">■ Other / Unweighted</text>'
        "</g>"
    )

    svg = (
        f'<svg xmlns="http://www.w3.org/2000/svg" width="{size}" height="{size}" viewBox="0 0 {size} {size}">\n'
        f'  <rect width="{size}" height="{size}" fill="#0f172a"/>\n'
        f'  <g stroke="#334155" stroke-width="1" stroke-dasharray="4 4">{"".join(grid)}</g>\n'
        + "\n".join(layers)
        + f"\n  {legend}\n</svg>\n"
    )
    out_svg.parent.mkdir(parents=True, exist_ok=True)
    out_svg.write_text(svg, encoding="utf-8")
    kb = out_svg.stat().st_size / 1024
    print(f"wrote {out_svg} ({kb:.1f} KB)")


def main():
    args = parse_args()
    filepath = Path(args.input).resolve()
    if not filepath.is_file():
        sys.exit(f"File not found: {filepath}")

    if args.inspect:
        load_scene(filepath)
        print_inspection(filepath)
    if args.mesh:
        export_mesh(filepath, args.mesh, not args.no_textures, args.embed_textures, args.webp_quality)
    if args.anim:
        export_animation(filepath, args.anim)
    if args.uv_template:
        export_uv_template(filepath, Path(args.uv_template))


if __name__ == "__main__":
    main()
