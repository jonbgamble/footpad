"""Rebuild runtime human heads from the rigged sources: blender -b -P assets/bin/generate-faces.py"""

from math import cos, sin, pi
from pathlib import Path
import sys

import bmesh
import bpy
from mathutils import Matrix, Vector
from mathutils.bvhtree import BVHTree
import numpy as np

BIN = Path(__file__).resolve().parent
ROOT = BIN.parents[1]
sys.path.insert(0, str(BIN))
from outfit_lib import export_overlay_glb, raycast_front


def texture(name, rgb):
    height, width = rgb.shape[:2]
    image = bpy.data.images.new(name, width=width, height=height, alpha=False)
    rgba = np.ones((height, width, 4), dtype=np.float32)
    rgba[:, :, :3] = np.clip(rgb, 0, 1)
    image.pixels.foreach_set(rgba.ravel())
    image.file_format = 'WEBP'
    image.filepath_raw = str(ROOT / 'www/tex' / f'unit.{name}.tex.webp')
    image.save()


def iris_texture():
    vertical, horizontal = np.mgrid[-1:1:256j, -1:1:256j]
    radius = np.hypot(horizontal, vertical)
    angle = np.arctan2(vertical, horizontal)
    fibers = .08 * np.sin(angle * 87 + np.sin(angle * 43) + radius * 4) + .05 * np.sin(angle * 171)
    ring = np.clip((.98 - radius) * 9, .24, 1)
    shade = (.85 + fibers - .18 * vertical) * ring
    texture('iris', shade[..., None])


def mouth_landmarks(male):
    return (25 if male else 24), (72 if male else 62)


def paint_skin(body, male, eye_height):
    size = 4096
    pixels = np.ones((size, size, 3), dtype=np.float32)
    mouth_width, mouth_drop = mouth_landmarks(male)
    mesh = body.data
    mesh.calc_loop_triangles()
    uv = mesh.uv_layers.active.data
    for triangle in mesh.loop_triangles:
        if triangle.material_index != 0 or triangle.center.y > -.09 or triangle.center.z < eye_height - .115:
            continue
        coords = np.array([mesh.vertices[index].co for index in triangle.vertices])
        points = np.array([uv[index].uv for index in triangle.loops]) * size - .5
        left, bottom = np.maximum(np.floor(points.min(axis=0)).astype(int), 0)
        right, top = np.minimum(np.ceil(points.max(axis=0)).astype(int) + 1, size)
        transform = np.column_stack((points, np.ones(3)))
        if abs(np.linalg.det(transform)) < .0001:
            continue
        rows, cols = np.mgrid[bottom:top, left:right]
        weights = np.stack((cols, rows, np.ones_like(cols)), axis=-1) @ np.linalg.inv(transform)
        inside = weights.min(axis=2) >= -.002
        lateral, depth, height = (weights[inside] @ coords).T
        lateral = np.abs(lateral) * 1000
        drop = (eye_height - height) * 1000
        width = lateral / mouth_width
        line = mouth_drop + 1.6 * width**2 - 1.1 * np.sin(width * pi)**2
        distance = drop - line
        upper = 7 + 2 * np.exp(-((width - .29) * 6)**2)
        thickness = np.where(distance < 0, upper, 10) * np.maximum(0, 1 - width**1.7)
        lips = np.clip((thickness - abs(distance)) * .68 + .5, 0, 1) * (width < 1)
        strength = lips * (.7 if male else 1) * (1 - .23 * np.tanh(distance / 3))
        crease = .34 * np.exp(-(distance / 1.5)**2) * np.clip((1.05 - width) * 7, 0, 1)
        socket = np.exp(-((lateral - 31) / 20)**2 - ((drop + 4) / 11)**2)
        cheek = np.exp(-((lateral - 43) / 21)**2 - ((drop - 24) / 16)**2)
        rgb = 1 - strength[:, None] * [.09, .43, .34] - crease[:, None]
        rgb -= socket[:, None] * [.15, .20, .18] + cheek[:, None] * [.01, .09, .06]
        pixels[rows[inside], cols[inside]] = rgb
    texture('human-male-face' if male else 'human-female-face', pixels)


def build(name):
    male = name == 'human-male'
    folder = f'mesh/unit.{name}/unit.{name}.mesh'
    bpy.ops.wm.open_mainfile(filepath=str(ROOT / 'assets' / (folder + '.blend')))
    body = next(obj for obj in bpy.context.scene.objects if obj.type == 'MESH')
    rig = next(obj for obj in bpy.context.scene.objects if obj.type == 'ARMATURE')
    mesh = body.data
    bm = bmesh.new()
    bm.from_mesh(mesh)
    bmesh.ops.delete(bm, geom=[face for face in bm.faces if face.material_index != 0], context='FACES')
    surface = BVHTree.FromBMesh(bm)
    deform = bm.verts.layers.deform.verify()
    uv = bm.loops.layers.uv.active
    head = body.vertex_groups['mixamorig:Head'].index
    eye_height = 1.770 if male else 1.641
    eye_x = .0315 if male else .030
    eye_y = -.135 if male else -.1185
    radius = .016 if male else .015
    def vertex(position):
        point = bm.verts.new(position)
        point[deform][head] = 1
        return point

    for side in (-1, 1):
        previous = None
        for step in range(33):
            fraction = step / 32
            lateral = side * (.013 + .036 * fraction)
            arch = eye_height + .015 + .0055 * sin(pi * fraction**1.4) - .0015 * fraction
            half = (.0034 if male else .0026) * (1 - fraction**2) * min(1, .24 + 10 * fraction)
            pair = []
            for sign in (-1, 1):
                hit, normal = raycast_front(surface, lateral, arch + sign * (half + .00012), .00065)
                pair.append(vertex(hit))
            if previous:
                corners = [previous[0], pair[0], pair[1], previous[1]]
                face = bm.faces.new(corners if side > 0 else corners[::-1])
                face.material_index = 4
                face.smooth = True
            previous = pair

        center = Vector((side * eye_x, eye_y, eye_height))
        previous = []
        for band, angle in enumerate([0, .17, .29, .43, .63, .88, 1.2, 1.57, 1.94, 2.3, 2.7, pi]):
            ring = []
            for step in range(32 if 0 < angle < pi else 1):
                phase = step * pi / 16
                offset = Vector((sin(angle) * cos(phase), -cos(angle), sin(angle) * sin(phase)))
                ring.append(vertex(center + offset * radius))
            if previous:
                for step in range(32):
                    points = [previous[step % len(previous)], ring[step % len(ring)],
                              ring[(step + 1) % len(ring)], previous[(step + 1) % len(previous)]]
                    face = bm.faces.new(list(dict.fromkeys(points)))
                    face.smooth = True
                    face.material_index = 3 if band == 1 else 2 if band <= 3 else 1
                    for loop in face.loops:
                        delta = (loop.vert.co - center) / (2 * radius * sin(.43))
                        loop[uv].uv = (.5 + delta.x, .5 + delta.z)
            previous = ring

    bm.to_mesh(mesh)
    bm.free()
    mesh.update()
    if not name.endswith('athletic'):
        paint_skin(body, male, eye_height)
    body.shape_key_add(name='Basis')
    eyes = {index for face in mesh.polygons if face.material_index in (1, 2, 3) for index in face.vertices}
    for direction, axis, angle in [('Left', 'Z', .26), ('Right', 'Z', -.26), ('Up', 'X', -.17), ('Down', 'X', .17)]:
        gaze = body.shape_key_add(name='look' + direction, from_mix=False)
        rotation = Matrix.Rotation(angle, 3, axis)
        for index in eyes:
            position = mesh.vertices[index].co
            center = Vector((eye_x if position.x > 0 else -eye_x, eye_y, eye_height))
            gaze.data[index].co = center + rotation @ (position - center)
    blink = body.shape_key_add(name='blink', from_mix=False)
    smile = body.shape_key_add(name='smile', from_mix=False)
    mouth_width, mouth_drop = mouth_landmarks(male)
    mouth_x = mouth_width / 1000
    mouth_z = eye_height - mouth_drop / 1000
    for point in mesh.vertices:
        lateral, depth, height = point.co
        offset = abs(lateral) - eye_x
        distance = height - eye_height
        if point.index in eyes:
            blink.data[point.index].co.y += .004
        elif abs(offset) < .017 and abs(distance) < .012 and depth < eye_y - .006:
            weight = min(1, (.012 - abs(distance)) / .005, (.017 - abs(offset)) / .005)
            blink.data[point.index].co.z += weight * (-.002 - distance)
        if point.index not in eyes and depth < eye_y + .025:
            dx = abs(lateral) - mouth_x
            dz = height - mouth_z
            corner = np.exp(-(dx / .018)**2 - (dz / .016)**2)
            cheek = np.exp(-((abs(lateral) - (mouth_x + .012)) / .022)**2 - ((height - (eye_height - .030)) / .018)**2)
            smile.data[point.index].co.x += (1 if lateral >= 0 else -1) * corner * .0035
            smile.data[point.index].co.y += corner * .0030
            smile.data[point.index].co.z += corner * .0055 + cheek * .0015
    export_overlay_glb(ROOT / 'www' / (folder + '.glb'), rig, [body])


iris_texture()
for archetype in ('human-female', 'human-female-athletic', 'human-male'):
    build(archetype)