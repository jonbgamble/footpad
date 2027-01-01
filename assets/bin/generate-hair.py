"""blender -b --python-exit-code 1 -P assets/bin/generate-hair.py -- /path/to/extracted/hair01"""

import json
from pathlib import Path
import runpy
import subprocess
import sys

import bmesh
import bpy
from mathutils import Matrix, Vector

BIN = Path(__file__).resolve().parent
ROOT = BIN.parents[1]
sys.path.insert(0, str(BIN))
from outfit_lib import attach_armature, export_overlay_glb
from bl_ext.blender_org.mpfb.services.humanservice import HumanService
from bl_ext.blender_org.mpfb.services.targetservice import TargetService

base = runpy.run_path(str(BIN / 'generate-base-humans.py'))

# Optional secondary-motion tail chains authored relative to the fitted hair's head center.
SPRING_TAILS = {
    'braid01': [{
        'prefix': 'hair_tail',
        'segments': 4,
        'z_top_offset': -0.11,
        'y_min': 0.01,
        'stiffness': 0.12,
        'damping': 0.25,
        'gravity': -9.0,
        'hitRadius': 0.035,
    }],
    'elvs-double-mh-braid': [
        {
            'prefix': 'hair_tail_l',
            'segments': 4,
            'z_top_offset': -0.11,
            'x_min': 0.0,
            'y_min': 0.01,
            'stiffness': 0.12,
            'damping': 0.25,
            'gravity': -9.0,
            'hitRadius': 0.035,
        },
        {
            'prefix': 'hair_tail_r',
            'segments': 4,
            'z_top_offset': -0.11,
            'x_max': 0.0,
            'y_min': 0.01,
            'stiffness': 0.12,
            'damping': 0.25,
            'gravity': -9.0,
            'hitRadius': 0.035,
        },
    ],
    'elvs-inverted-curly-bob': [
        {
            'prefix': 'hair_fl',
            'segments': 2,
            'z_top_offset': -0.06,
            'x_min': 0.02,
            'y_max': 0.02,
            'stiffness': 0.25,
            'damping': 0.35,
            'gravity': -5.0,
            'hitRadius': 0.01,
        },
        {
            'prefix': 'hair_fr',
            'segments': 2,
            'z_top_offset': -0.06,
            'x_max': -0.02,
            'y_max': 0.02,
            'stiffness': 0.25,
            'damping': 0.35,
            'gravity': -5.0,
            'hitRadius': 0.01,
        },
    ],
    'elvs-short-daisy-hair': [
        {
            'prefix': 'hair_fl',
            'segments': 2,
            'z_top_offset': -0.06,
            'x_min': 0.02,
            'y_max': 0.02,
            'stiffness': 0.20,
            'damping': 0.32,
            'gravity': -6.5,
            'hitRadius': 0.01,
        },
        {
            'prefix': 'hair_fr',
            'segments': 2,
            'z_top_offset': -0.06,
            'x_max': -0.02,
            'y_max': 0.02,
            'stiffness': 0.20,
            'damping': 0.32,
            'gravity': -6.5,
            'hitRadius': 0.01,
        },
        {
            'prefix': 'hair_back',
            'segments': 2,
            'z_top_offset': -0.06,
            'y_min': 0.02,
            'stiffness': 0.20,
            'damping': 0.32,
            'gravity': -6.5,
            'hitRadius': 0.015,
        },
    ],
    'long01': [{
        'prefix': 'hair_tail',
        'segments': 5,
        'z_top_offset': -0.10,
        'y_min': 0.01,
        'stiffness': 0.14,
        'damping': 0.28,
        'gravity': -9.0,
        'hitRadius': 0.035,
    }],
    'ponytail01': [{
        'prefix': 'hair_tail',
        'segments': 3,
        'z_top_offset': -0.06,
        'y_min': 0.04,
        'stiffness': 0.14,
        'damping': 0.25,
        'gravity': -9.0,
        'hitRadius': 0.03,
    }],
}


def in_region(co, cfg):
    if 'x_min' in cfg and co.x < cfg['x_min']:
        return False
    if 'x_max' in cfg and co.x > cfg['x_max']:
        return False
    if 'y_min' in cfg and co.y < cfg['y_min']:
        return False
    if 'y_max' in cfg and co.y > cfg['y_max']:
        return False
    return True


def add_tail_chain(rig, obj, target, cfg):
    """Add a bone chain along a trailing hair lock/region and return created bone names."""
    z_top = target.z + cfg['z_top_offset']
    tail_verts = [v for v in obj.data.vertices if v.co.z <= z_top and in_region(v.co, cfg)]
    if len(tail_verts) < 10:
        return []
    z_bot = min(v.co.z for v in tail_verts)
    n = cfg['segments']
    step = (z_top - z_bot) / n
    if step <= 0.01:
        return []

    points = []
    for i in range(n + 1):
        z_target = z_top - i * step
        band = [v.co for v in tail_verts if abs(v.co.z - z_target) <= max(0.03, step * 0.45)]
        if not band:
            band = [v.co for v in tail_verts if abs(v.co.z - z_target) <= step]
        avg = sum(band, Vector()) / len(band) if band else Vector((0, cfg.get('y_min', 0), z_target))
        points.append(Vector((avg.x, avg.y, z_target)))

    # Add connected bone chain under mixamorig:Head.
    names = [f"{cfg['prefix']}_{i}" for i in range(n)]
    prev_active = bpy.context.view_layer.objects.active
    bpy.context.view_layer.objects.active = rig
    bpy.ops.object.mode_set(mode='EDIT')
    eb = rig.data.edit_bones
    parent = eb['mixamorig:Head']
    for i, name in enumerate(names):
        bone = eb.new(name)
        bone.head = points[i]
        bone.tail = points[i + 1]
        bone.parent = parent
        bone.use_connect = i > 0
        parent = bone
    bpy.ops.object.mode_set(mode='OBJECT')
    bpy.context.view_layer.objects.active = prev_active

    # Smoothly blend weights from mixamorig:Head into the new chain along Z.
    head_vg = obj.vertex_groups['mixamorig:Head']
    tail_vgs = [obj.vertex_groups.new(name=name) for name in names]
    blend_zone = step * 0.65
    for v in obj.data.vertices:
        if not in_region(v.co, cfg) or v.co.z > z_top + blend_zone:
            continue
        if v.co.z >= z_top:
            t = (z_top + blend_zone - v.co.z) / blend_zone
            head_vg.add([v.index], 1.0 - t, 'REPLACE')
            tail_vgs[0].add([v.index], t, 'REPLACE')
            continue
        pos = max(0.0, min(float(n) - 1e-4, (z_top - v.co.z) / step))
        i0 = min(n - 1, int(pos))
        frac = pos - i0
        if frac < 0.5 or i0 == n - 1:
            # Blend with previous bone or Head in upper half of segment.
            w_prev = 0.5 - frac
            w_cur = 1.0 - w_prev
            head_vg.remove([v.index])
            if i0 == 0:
                head_vg.add([v.index], w_prev, 'REPLACE')
            else:
                tail_vgs[i0 - 1].add([v.index], w_prev, 'REPLACE')
            tail_vgs[i0].add([v.index], w_cur, 'REPLACE')
        else:
            # Blend toward next bone in lower half of segment.
            w_next = frac - 0.5
            w_cur = 1.0 - w_next
            head_vg.remove([v.index])
            tail_vgs[i0].add([v.index], w_cur, 'REPLACE')
            tail_vgs[i0 + 1].add([v.index], w_next, 'REPLACE')
    return names


def remove_bones(rig, names):
    if not names:
        return
    prev_active = bpy.context.view_layer.objects.active
    bpy.context.view_layer.objects.active = rig
    bpy.ops.object.mode_set(mode='EDIT')
    eb = rig.data.edit_bones
    for name in names:
        if name in eb:
            eb.remove(eb[name])
    bpy.ops.object.mode_set(mode='OBJECT')
    bpy.context.view_layer.objects.active = prev_active


def property_path(source, key):
    for line in source.read_text(errors='replace').splitlines():
        fields = line.split(maxsplit=1)
        if len(fields) == 2 and fields[0] == key:
            return source.parent / fields[1].strip()
    return None


def roots(body, rig, center):
    cap = bmesh.new()
    cap.from_mesh(body.data)
    remove = []
    for face in cap.faces:
        point = face.calc_center_median() - center
        hairline = max(-.025, .069 - .55 * point.y - .18 * abs(point.x))
        if face.material_index != 0 or point.z < hairline:
            remove.append(face)
    bmesh.ops.delete(cap, geom=remove, context='FACES')
    for point in cap.verts:
        point.co += point.normal * .0015
    mesh = bpy.data.meshes.new('roots')
    cap.to_mesh(mesh)
    cap.free()
    obj = bpy.data.objects.new('roots', mesh)
    bpy.context.collection.objects.link(obj)
    obj.vertex_groups.new(name='mixamorig:Head').add(list(range(len(mesh.vertices))), 1, 'REPLACE')
    attach_armature(obj, rig)
    mesh.materials.append(base['make_mat']('hairRoots', (1, 1, 1, 1), .9))
    return obj


def fit(spec, proxies, catalog):
    name = spec['name']
    folder = f'mesh/unit.{name}'
    bpy.ops.wm.open_mainfile(filepath=str(ROOT / 'assets' / folder / f'unit.{name}.mesh.blend'))
    rig = next(obj for obj in bpy.context.scene.objects if obj.type == 'ARMATURE')
    body = next(obj for obj in bpy.context.scene.objects if obj.type == 'MESH')
    macro = TargetService.get_default_macro_info_dict()
    macro.update(spec['macro'])
    human = HumanService.create_human(mask_helpers=True, detailed_helpers=True, extra_vertex_groups=False,
        feet_on_ground=False, scale=0.1, macro_detail_dict=macro)
    bpy.context.view_layer.objects.active = human
    bpy.ops.object.shape_key_remove(all=True, apply_mix=True)
    eyes = base['measure_helper_eyes'](human)
    center = sum((eye[1] for eye in eyes), Vector()) / len(eyes)
    sclera = [body.data.vertices[index].co for face in body.data.polygons
              if body.data.materials[face.material_index].name == 'sclera' for index in face.vertices]
    target = Vector([0, max(point.y for point in sclera) - eyes[0][2] * .94,
                     (max(point.z for point in sclera) + min(point.z for point in sclera)) / 2])
    for proxy in proxies:
        style = proxy.stem.lower().replace('_', '-')
        obj = HumanService.add_mhclo_asset(str(proxy), human, asset_type='Hair', subdiv_levels=0,
            material_type='NONE', set_up_rigging=False, import_subrig=False, import_weights=False)
        bpy.context.view_layer.update()
        obj.data.transform(Matrix.Translation(target - center) @ obj.matrix_world)
        obj.parent = None
        obj.matrix_world = Matrix.Identity(4)
        obj.modifiers.clear()
        obj.vertex_groups.clear()
        base['decimate_mesh'](obj, 9000)
        obj.vertex_groups.new(name='mixamorig:Head').add(list(range(len(obj.data.vertices))), 1, 'REPLACE')
        attach_armature(obj, rig)
        obj.data.materials.clear()
        obj.data.materials.append(bpy.data.materials.get('hair') or base['make_mat']('hair', (1, 1, 1, 1), .78))
        tail_cfgs = SPRING_TAILS.get(style, [])
        tail_bones = []
        spring_chains = []
        for tail_cfg in tail_cfgs:
            created = add_tail_chain(rig, obj, target, tail_cfg)
            if created:
                tail_bones.extend(created)
                spring_chains.append({
                    'bones': created,
                    'stiffness': tail_cfg['stiffness'],
                    'damping': tail_cfg['damping'],
                    'gravity': tail_cfg['gravity'],
                    'hitRadius': tail_cfg['hitRadius'],
                })
        mesh = f'mesh/unit.humanoid-hair/{name}/unit.hair-{style}.mesh.glb'
        parts = [obj]
        if style == 'cortu-short-messy-hair':
            parts.append(roots(body, rig, target))
        export_overlay_glb(ROOT / 'www' / mesh, rig, parts)
        remove_bones(rig, tail_bones)
        entry = catalog.setdefault(style, {'label': style.replace('-', ' ').title(), 'byArchetype': {}})
        if len(parts) > 1:
            entry['roots'] = True
        if spring_chains:
            entry['springChains'] = spring_chains
        entry['byArchetype'][name] = mesh
        if name == 'human-female':
            entry['byArchetype']['human-female-athletic'] = mesh
            mat = property_path(proxy, 'material')
            diffuse = property_path(mat, 'diffuseTexture') if mat and mat.is_file() else None
            if diffuse and diffuse.is_file():
                texture = f'tex/unit.hair-{style}.tex.webp'
                subprocess.run(['magick', str(diffuse), '-resize', '1024x1024>', '-colorspace', 'Gray',
                    '-channel', 'RGB', '-contrast-stretch', '1%x1%', '-level', '0%,100%,2', '+channel',
                    str(ROOT / 'www' / texture)], check=True)
                entry['texture'] = texture
        print('Fitted', name, style, len(obj.data.vertices), [tuple(round(axis, 3) for axis in pt) for pt in (obj.bound_box[0], obj.bound_box[6])])
        for part in parts:
            bpy.data.objects.remove(part, do_unlink=True)


args = sys.argv[sys.argv.index('--') + 1:]
merge = '--merge' in args
dirs = [Path(arg).resolve() for arg in args if arg != '--merge']
if len(dirs) != 1:
    raise ValueError('Usage: ... -- [--merge] /path/to/extracted/hair')
sources = sorted(dirs[0].rglob('*.mhclo'))
if not sources:
    raise ValueError('No hair proxies found')
catalog_path = ROOT / 'www/catalogs/hair.json'
styles = json.loads(catalog_path.read_text()) if merge and catalog_path.is_file() else {}
for spec in base['SPECS']:
    fit(spec, sources, styles)
catalog_path.write_text(json.dumps(dict(sorted(styles.items())), indent=2) + '\n')