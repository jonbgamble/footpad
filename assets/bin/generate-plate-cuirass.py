"""Run with blender -b -P assets/bin/generate-plate-cuirass.py [-- --archetype NAME --pauldron]."""

import argparse
import json
import sys
from math import atan2, cos, sin, tau
from pathlib import Path

import bmesh
import bpy
import numpy as np

sys.path.insert(0, str(Path(__file__).parent))
from outfit_lib import (
    FEMALE_ARCHETYPES, export_overlay_glb, extract_body_shell, fbm, fit_fixed_parts, make_material,
    make_bvh, make_mesh_object, save_gray_webp, transfer_weights_from_body,
)

ROOT = Path(__file__).resolve().parents[2]
WEB = ROOT / "www"


def worn_metal():
    size = 256
    rng = np.random.default_rng(318)
    rows, cols = np.indices((size, size), dtype=np.float32)
    patina = fbm(size, size, 82, ((32, .4), (12, .3), (5, .2), (2, .1)))
    blend = np.sin(cols * tau / (2 * size)) ** 2
    patina = patina * blend + np.roll(patina, size // 2, axis=1) * (1 - blend)
    patina = patina * blend.T + np.roll(patina, size // 2, axis=0) * (1 - blend.T)
    grain = rng.normal(0, .035, patina.shape)
    finish = .78 + .72 * (patina - .5) + grain + np.roll(grain, 1, axis=1)
    for _ in range(85):
        angle = rng.uniform(0, tau)
        length = rng.uniform(4, 23)
        across = (cols - rng.uniform(0, size)) % size - size / 2
        along = (rows - rng.uniform(0, size)) % size - size / 2
        distance = across * cos(angle) + along * sin(angle)
        fade = np.maximum(0, 1 - abs(along * cos(angle) - across * sin(angle)) / length)
        finish += fade * (.34 * np.maximum(0, 1 - abs(distance - 1)) - .38 * np.maximum(0, 1 - abs(distance)))
    save_gray_webp(np.clip(finish, .45, .98), WEB / "tex/unit.worn-metal.tex.webp", quality=78)


def build(archetype, leather=True):
    folder = Path("mesh") / f"unit.{archetype}"
    source = ROOT / "assets" / folder
    bpy.ops.wm.open_mainfile(filepath=str(source / f"unit.{archetype}.mesh.blend"))
    armature = bpy.data.objects["Armature"]
    body = bpy.data.objects[archetype]
    key = "plate-cuirass" if leather else "plate-cuirass-pauldrons"
    outfit = json.loads((WEB / "catalogs/outfits.json").read_text())[key]
    stem = f"unit.{key}.mesh"
    textures = outfit["byArchetype"][archetype]["textures"]
    if not leather and archetype == "human-female":
        worn_metal()
    plate, brass, hide, cloth, strap = [
        make_material(slot, WEB / textures[slot], roughness, metallic)
        for slot, roughness, metallic in (
            ("plate", .49, .48), ("metal", .39, .16),
            ("leatherPrimary", .55, 0), ("clothPrimary", .78, 0), ("leatherSecondary", .46, 0),
        )
    ]
    parts = []
    shoulder_start = .055 if leather else .10
    suit = extract_body_shell(body, armature, "Gambeson", lambda pos, *_: .71 < pos.z < 1.10
                              or (1.29 < pos.z < 1.56 and shoulder_start < abs(pos.x) < .34),
                              .008, 0, cloth, smooth_iters=0)
    if leather:
        suit.data.materials.append(hide)
        for face in suit.data.polygons:
            if face.center.z > 1.2:
                face.material_index = 1
        for vertex in suit.data.vertices:
            if vertex.co.z > 1.42:
                vertex.co.z += .009
    boots = extract_body_shell(body, armature, "Boots", lambda pos, *_: .035 < pos.z < .57,
                               .008, 0, hide, smooth_iters=0)
    for garment, planes in [
        (suit, [((0, 0, .78), (0, 0, -1)), ((0, 0, 1.48), (0, 0, 1)),
                ((.265, 0, 0), (1, 0, 0)), ((-.265, 0, 0), (-1, 0, 0))]),
        (boots, [((0, 0, .555), (0, 0, 1))]),
    ]:
        mesh = bmesh.new()
        mesh.from_mesh(garment.data)
        for origin, normal in planes:
            bmesh.ops.bisect_plane(mesh, geom=[*mesh.verts, *mesh.edges, *mesh.faces],
                                   plane_co=origin, plane_no=normal, clear_outer=True)
        mesh.to_mesh(garment.data)
        mesh.free()
        parts.append(garment)
    for loop in boots.data.loops:
        pos = boots.data.vertices[loop.vertex_index].co
        angle = atan2(abs(pos.x) - (.183 - .085 * pos.z), -.03 - pos.y)
        boots.data.uv_layers.active.data[loop.index].uv = (angle / tau, pos.z * 3)

    def loft(name, material, profile, *, side=1, arm=False, segments=16, span=.5, turn=0, front=None, armholes=False):
        """Centimeter sections: height, lateral/depth centers, radii, optional front point."""
        mesh = bmesh.new()
        previous = None
        closed = span == .5
        count = segments if closed else segments + 1
        for level, center, depth, width, radius, *point in profile:
            ring = []
            for index in range(count):
                angle = tau * span * (2 * index / segments - 1)
                height = level + (point[0] if point else 0) * max(0, 1 - abs(angle) / 1.57) ** 2
                lateral = center + width * sin(angle + turn)
                forward = depth - radius * cos(angle + turn)
                if front and level in front:
                    sample = abs(index - segments // 2)
                    if sample < len(front[level]):
                        forward = -front[level][sample]
                pos = (side * height, forward, lateral) if arm else (side * lateral, forward, height)
                ring.append(mesh.verts.new(tuple(value / 100 for value in pos)))
            if previous:
                for index in range(segments):
                    if armholes and 132 < level <= 146 and 4 <= index % 12 < 8:
                        continue
                    after = (index + 1) % count
                    face = mesh.faces.new((previous[index], previous[after], ring[after], ring[index]))
                    if (side < 0) != arm:
                        face.normal_flip()
            previous = ring
        if armholes:
            edges = [edge for edge in mesh.edges if edge.is_boundary and all(1.30 < vert.co.z < 1.47 for vert in edge.verts)]
            boundary = {vert for edge in edges for vert in edge.verts}
            for vertex in boundary:
                pos = vertex.co
                if pos.z < 1.33:
                    pos.z += .12 * abs(pos.y + .048)
                elif pos.z > 1.45:
                    pos.z += .026 - .16 * abs(pos.y + .006)
                else:
                    pos.x *= .84
                    pos.y = -.02 + (pos.y + .02) * 1.36
                if pos.y > 0:
                    pos.y += .024
            positions = {vertex: vertex.co.copy() for vertex in boundary}
            for vertex in boundary:
                neighbors = [positions[edge.other_vert(vertex)] for edge in vertex.link_edges if edge.is_boundary]
                vertex.co = vertex.co.lerp((neighbors[0] + neighbors[1]) / 2, .4)
            rim = bmesh.ops.extrude_edge_only(mesh, edges=edges)
            for element in rim["geom"]:
                if isinstance(element, bmesh.types.BMFace):
                    element.material_index = 1
                elif isinstance(element, bmesh.types.BMVert):
                    element.co.x *= 1.05
                    element.co.y = -.02 + (element.co.y + .02) * .94
                    element.co.z = 1.40 + (element.co.z - 1.40) * .94
            bmesh.ops.delete(mesh, geom=[vert for vert in mesh.verts if not vert.link_faces], context="VERTS")
        part = make_mesh_object(name, mesh, material, "arm" if arm else "cyl")
        if armholes:
            part.data.materials.append(brass)
        parts.append(part)
        return part

    def inlay(name, surface, strokes, facing=-1):
        bvh = make_bvh(surface)
        mesh = bmesh.new()
        for stroke in strokes:
            previous = None
            for lateral, height, half_width in stroke:
                row = []
                for delta in (-half_width, half_width):
                    origin = (lateral / 100, facing, (height + delta) / 100)
                    pos, normal, *_ = bvh.ray_cast(origin, (0, -facing, 0))
                    row.append(mesh.verts.new(pos + normal * .004))
                if previous:
                    face = mesh.faces.new((previous[0], row[0], row[1], previous[1]))
                    face.normal_update()
                    if face.normal.y * facing < 0:
                        face.normal_flip()
                previous = row
        detail = make_mesh_object(name, mesh, brass, "planar_y")
        parts.append(detail)

    loft("Gorget lip", brass, [(149.4, 0, -1, 7.4, 7.4), (150.1, 0, -1, 7.3, 7.3)])
    chest = loft("Breastplate", plate, [
        (120, 0, -5.5, 15, 11.3, -4), (124, 0, -5.5, 16.4, 13, -1),
        (126, 0, -5.5, 17.6, 14.7), (129, 0, -5.4, 18.2, 15.8),
        (132, 0, -4.8, 18, 15.2), (135, 0, -3.5, 17.8, 13.8),
        (138, 0, -2, 17.8, 12.2), (143, 0, -1, 15, 10.5, -3), (146, 0, -.6, 10.8, 9.6),
        (148, 0, -.6, 8.2, 8.2), (150, 0, -1, 7, 7),
    ], segments=24, armholes=leather, front={
        120: (16.8, 16.7, 15.9, 13.8),
        124: (16.5, 16.9, 16.6, 14),
        126: (16.8, 18.2, 19, 16.3),
        129: (17, 19.3, 20.1, 17.5),
        132: (16.5, 18.1, 18.8, 16.6),
        135: (15.3, 16, 16.2, 14.7),
    })
    if not leather:
        inlay("Back chevrons", chest, [[(step, level + abs(step) * .55, .38)
                                       for step in range(-12, 13, 2)] for level in (129, 132)], facing=1)
    for index in range(3):
        base = 107 + 5 * index
        width = 14.4 + .25 * abs(index - 1)
        loft("Lame", plate, [(base, 0, -5, width, 10.9, -4), (base+2, 0, -5, width, 10.7, -4),
                             (base+7, 0, -5, width-.5, 10.3, -4)])
        loft("Lame edge", brass, [(base, 0, -5, width+.2, 11.1, -4), (base+.45, 0, -5, width+.2, 11.1, -4)])
    belt = loft("Waistbelt", hide, [(98, 0, -2, 18.4, 14, -3), (102, 0, -3, 17.4, 13.5, -3),
                                    (108, 0, -4, 15, 11.6, -4)])
    inlay("Clasp", belt, [[(step, 99 + sign * (3 - abs(step) * .6), .65)
                           for step in range(-5, 6)] for sign in (-1, 1)] + [
                               [(-1.4, 99, .1), (0, 99, 1.9), (1.4, 99, .1)]])
    for side in (-1, 1):
        def limb(name, material, profile, **kwargs):
            loft(name, material, profile, side=side, segments=10 if "span" in kwargs else 12, **kwargs)

        for tier in range(2):
            level = 87 + tier * 6
            width = 21 - tier
            limb("Tasset", plate, [(level, 0, -2, width, 15.8, -5), (level+4, 0, -2, width-.4, 15.3, -4),
                                   (level+7, 0, -2, width-1, 14.8, -2),
                                   (level+7, 0, -2, width-4, 12, -2)], span=.17, turn=1.45)
            limb("Tasset edge", brass, [(level, 0, -2, width+.3, 16.1, -5),
                                        (level+.7, 0, -2, width+.2, 16, -5)], span=.17, turn=1.45)
        if leather:
            limb("Leather sleeve", hide, [
                (9, 139, -2, 6.5, 6), (17, 139.8, -1.5, 7.2, 6.8),
                (22, 140.3, -1.8, 6, 6.1), (27, 140, -2, 5.2, 5.1),
            ], arm=True)
            limb("Folded sleeve cuff", hide, [
                (26.5, 140, -2, 5.1, 5), (26.5, 140, -2, 5.7, 5.6),
                (27.1, 140, -2, 5.7, 5.6), (30.2, 140, -2, 5.1, 5),
                (30.5, 140, -2, 4.9, 4.8), (30.5, 140, -2, 3.7, 3.7),
            ], arm=True)
        else:
            reach = 30 if side == -1 else 27
            limb("Shoulder", plate, [(11, 141, -1, 3, 4), (12, 141, -1, 7, 9), (18, 141, -1, 9.5, 9.8),
                                      (23, 141, -1, 8, 8), (reach, 140, -2, 5.9, 6)], arm=True)
            limb("Shoulder welt", brass, [(reach-.8, 140, -2, 6.5, 6.5), (reach, 140, -2, 6.3, 6.3)], arm=True)
            if side == -1:
                limb("Mantle", plate, [(10, 142, -1, 3, 4), (11, 142, -1, 7, 9), (17, 142, -1, 11, 11.5),
                                        (25, 141, -1, 10, 10), (24, 141, -1, 7, 7)], arm=True)
                limb("Mantle edge", brass, [(24, 141, -1, 10.5, 10.6), (25, 141, -1, 10.4, 10.5)], arm=True)
        limb("Vambrace", plate, [(46, 139.9, -2, 5.6, 5.4, -3), (50, 139.9, -2, 5, 4.7),
                                 (62, 139.7, -2, 3.3, 3.2), (67, 139.7, -2, 3.6, 3.6)], arm=True)
        limb("Vambrace lip", brass, [(46, 139.9, -2, 5.9, 5.7, -3), (47, 139.9, -2, 5.8, 5.6, -3)], arm=True)
        limb("Wrist plate", plate, [(57, 139.8, -2, 4.7, 4.5, -3), (64, 139.7, -2, 3.7, 3.6)], arm=True)
        limb("Wrist plate edge", brass, [(57, 139.8, -2, 4.9, 4.7, -3), (57.6, 139.8, -2, 4.9, 4.7, -3)], arm=True)
        limb("Wrist", brass, [(66, 139.7, -2, 3.8, 3.8), (67, 139.7, -2, 3.9, 3.9)], arm=True)
        limb("Thigh strap", hide, [(77, 10.7, -4.9, 9.6, 10), (81, 10.7, -4.9, 9.8, 10.4)])
        sole = [(0, 18, -9, 6.1 * scale, 15.4 * scale) for scale in (.01, .3, .5, .7, 1)]
        limb("Vamp", hide, [*sole, (1.4, 18, -9, 6.2, 15.5), (3.6, 18, -9, 6, 15.2),
                            (5, 18, -8, 5.7, 13.6), (8, 17.7, -4, 4.9, 9),
                            (12, 17.5, -2.5, 4, 5.6), (15, 17.4, -2, 4, 4.7)])
        for direction in (-1, 1):
            radius = 5.5 + direction * .15
            limb("Ankle wrap", strap, [(13, 17.5, -2.5, radius-.7, radius, 4),
                                       (15, 17.4, -2.5, radius-.7, radius, 4)], turn=direction * .75)
        limb("Folded cuff", hide, [(53, 13.8, -5, 7.6, 8.7, 1), (56, 13.5, -5, 7.2, 8.4, 1),
                                   (60, 13, -5, 7.2, 8.3, 2), (60, 13, -5, 5, 6, 2)])

    profiles = [part for part in parts if part not in (suit, boots)]
    if archetype != "human-female":
        reference = source.parent / "unit.human-female" / "unit.human-female.mesh.blend"
        fit_fixed_parts(body, reference, profiles)
    for part in profiles:
        transfer_weights_from_body(part, body, armature)

    for part in parts:
        part.data.uv_layers.active.name = "UVMap"
        for vertex in part.data.vertices:
            vertex.co.z = max(0, vertex.co.z)
    bpy.context.preferences.filepaths.save_version = 0
    bpy.ops.wm.save_as_mainfile(filepath=str(source / f"{stem}.blend"))
    bpy.context.view_layer.objects.active = suit
    simplify = suit.modifiers.new("Underlayer", "DECIMATE")
    simplify.ratio = .5
    bpy.ops.object.modifier_apply(modifier=simplify.name)
    bpy.ops.object.select_all(action="DESELECT")
    for part in parts:
        part.select_set(True)
    bpy.ops.object.join()
    suit.name = outfit["label"]
    print(export_overlay_glb(WEB / folder / f"{stem}.glb", armature, [suit]))


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--archetype", choices=FEMALE_ARCHETYPES, default="human-female")
    parser.add_argument("--pauldron", action="store_true")
    args = parser.parse_args(sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else [])
    build(args.archetype, leather=not args.pauldron)