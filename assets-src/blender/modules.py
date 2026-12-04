import math
import random
import bpy
import bmesh
import mathutils


def _link(obj, collection):
    collection.objects.link(obj)
    return obj


def _make_box(name, size, loc, mat, col, bevel=0.012, segs=2, rot=(0, 0, 0)):
    mesh = bpy.data.meshes.new(name)
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1.0)
    bmesh.ops.scale(bm, vec=size, verts=bm.verts)
    if bevel > 0:
        bmesh.ops.bevel(bm, geom=bm.edges[:], offset=bevel, segments=segs, affect="EDGES", clamp_overlap=True)
    bm.to_mesh(mesh)
    bm.free()
    obj = bpy.data.objects.new(name, mesh)
    obj.location = loc
    obj.rotation_euler = rot
    obj.data.materials.append(mat)
    for p in obj.data.polygons:
        p.use_smooth = True
    return _link(obj, col)


def _make_cyl(name, radius, depth, loc, mat, col, verts=32, bevel=0.008, rot=(0, 0, 0)):
    mesh = bpy.data.meshes.new(name)
    bm = bmesh.new()
    bmesh.ops.create_cone(bm, cap_ends=True, cap_tris=False, segments=verts, radius1=radius, radius2=radius, depth=depth)
    bmesh.ops.rotate(bm, cent=(0, 0, 0), matrix=mathutils.Matrix.Rotation(math.pi / 2, 3, "X"), verts=bm.verts)
    if bevel > 0:
        edges = [e for e in bm.edges if len(e.link_faces) == 2 and e.calc_face_angle(0) > 0.5]
        if edges:
            bmesh.ops.bevel(bm, geom=edges, offset=bevel, segments=2, affect="EDGES", clamp_overlap=True)
    bm.to_mesh(mesh)
    bm.free()
    obj = bpy.data.objects.new(name, mesh)
    obj.location = loc
    obj.rotation_euler = rot
    obj.data.materials.append(mat)
    for p in obj.data.polygons:
        p.use_smooth = True
    return _link(obj, col)


def _make_torus(name, major_r, minor_r, loc, mat, col, rot=(0, 0, 0), scale=(1, 1, 1), major_seg=64, minor_seg=12):
    bpy.ops.mesh.primitive_torus_add(major_segments=major_seg, minor_segments=minor_seg, major_radius=major_r, minor_radius=minor_r)
    obj = bpy.context.active_object
    obj.name = name
    for c in list(obj.users_collection):
        c.objects.unlink(obj)
    col.objects.link(obj)
    obj.location = loc
    obj.rotation_euler = rot
    obj.scale = scale
    obj.data.materials.append(mat)
    for p in obj.data.polygons:
        p.use_smooth = True
    return obj


def build_sci_fi_bookshelf(col, mats, origin=(0, 0, 0), include_books=True):
    """Future-tech modular bookshelf: matte aero-ceramic frame, glowing telemetry ticks,
    floating glass retainer edges, overhead holographic category projection banner, and book slots."""
    ox, oy, oz = origin
    root = bpy.data.objects.new("Mod_SciFi_Bookshelf", None)
    root.location = (ox, oy, oz)
    _link(root, col)

    def add(obj):
        obj.parent = root
        return obj

    W, D, H = 2.60, 0.62, 2.95
    # Floating recessed plinth with continuous cyan under-glow
    add(_make_box("Shelf_Plinth", (W - 0.14, 0.14, D - 0.08), (0, 0.07, -0.02), mats["slate"], col, bevel=0.015))
    add(_make_box("Shelf_BaseGlow", (W - 0.18, 0.016, 0.016), (0, 0.025, D / 2 - 0.05), mats["led_cyan"], col, bevel=0.002))

    # Matte aero-ceramic side fins with integrated vertical cyan status ticks
    for side in (-1, 1):
        sx = side * (W / 2 - 0.065)
        add(_make_box(f"Shelf_Fin_{side}", (0.12, H - 0.14, D), (sx, H / 2 + 0.07, 0), mats["ceramic"], col, bevel=0.022, segs=3))
        add(_make_box(f"Shelf_FinInlay_{side}", (0.022, H - 0.42, 0.028), (sx, H / 2 + 0.06, D / 2 - 0.005), mats["slate"], col, bevel=0.004))
        for t in range(5):
            ty = 0.46 + t * 0.52
            add(_make_box(f"Shelf_Tick_{side}_{t}", (0.014, 0.09, 0.016), (sx, ty, D / 2 + 0.004), mats["led_cyan"], col, bevel=0.002))

    # Slim satin-titanium center divider + bright acoustic-ceramic slatted back panel
    add(_make_box("Shelf_CenterMullion", (0.055, H - 0.42, D - 0.08), (0, H / 2 - 0.04, -0.02), mats["titanium"], col, bevel=0.008))
    add(_make_box("Shelf_BackPanel", (W - 0.22, H - 0.22, 0.04), (0, H / 2 + 0.06, -D / 2 + 0.03), mats["slate"], col, bevel=0.006))
    for i in range(-5, 6):
        if i == 0:
            continue
        add(_make_box(f"Shelf_BackSlat_{i}", (0.032, H - 0.44, 0.02), (i * 0.21, H / 2 - 0.04, -D / 2 + 0.055), mats["wood"], col, bevel=0.004))

    # Overhead sleek canopy + floating holographic category projection sign
    add(_make_box("Shelf_Crown", (W + 0.04, 0.18, D + 0.04), (0, H - 0.09, 0.01), mats["ceramic"], col, bevel=0.020, segs=3))
    add(_make_box("Shelf_EmitterBar", (1.46, 0.028, 0.045), (0, H - 0.18, D / 2 + 0.02), mats["slate"], col, bevel=0.004))
    add(_make_box("Shelf_EmitterGlow", (1.38, 0.010, 0.016), (0, H - 0.195, D / 2 + 0.032), mats["led_cyan"], col, bevel=0.001))
    # Floating translucent holographic header glass projecting above/in front of canopy
    add(_make_box("Shelf_HoloBanner", (1.42, 0.18, 0.008), (0, H - 0.06, D / 2 + 0.075), mats["holo_ui"], col, bevel=0.002))
    add(_make_box("Shelf_HoloBannerRimT", (1.44, 0.008, 0.012), (0, H + 0.032, D / 2 + 0.075), mats["led_cyan"], col, bevel=0.001))
    add(_make_box("Shelf_HoloBannerRimB", (1.44, 0.008, 0.012), (0, H - 0.152, D / 2 + 0.075), mats["led_cyan"], col, bevel=0.001))

    deck_ys = [0.18, 0.70, 1.22, 1.74, 2.26]
    rng = random.Random(42)
    book_mats = [mats[k] for k in ("book_teal", "book_navy", "book_slate", "book_ochre", "book_rust", "book_ivory", "book_forest")]
    anchors = []

    for idx, dy in enumerate(deck_ys):
        add(_make_box(f"Shelf_Deck_{idx}", (W - 0.22, 0.038, D - 0.06), (0, dy, 0.005), mats["wood"], col, bevel=0.008))
        add(_make_box(f"Shelf_DeckLip_{idx}", (W - 0.22, 0.014, 0.014), (0, dy + 0.008, D / 2 - 0.025), mats["brass"], col, bevel=0.002))
        if idx > 0:
            add(_make_box(f"Shelf_LED_{idx}", (W - 0.30, 0.010, 0.018), (0, dy - 0.022, D / 2 - 0.08), mats["led_warm"], col, bevel=0.001))
        if idx >= 1:
            add(_make_box(f"Shelf_GlassRail_{idx}", (W - 0.26, 0.055, 0.008), (0, dy + 0.056, D / 2 - 0.03), mats["glass"], col, bevel=0.001))

        if include_books and idx < 4:
            for bay in (-1, 1):
                cursor_x = bay * 0.62 - 0.46
                end_x = bay * 0.62 + 0.46
                slot_i = 0
                while cursor_x < end_x - 0.06:
                    bw = rng.uniform(0.034, 0.058)
                    bh = rng.uniform(0.29, 0.38)
                    bd = rng.uniform(0.24, 0.29)
                    bx = cursor_x + bw * 0.5
                    by = dy + 0.020 + bh * 0.5
                    bz = rng.uniform(-0.02, 0.03)
                    bmat = rng.choice(book_mats)
                    add(_make_box(f"Book_{idx}_{bay}_{slot_i}", (bw, bh, bd), (bx, by, bz), bmat, col, bevel=0.004))
                    add(_make_box(f"BookPages_{idx}_{bay}_{slot_i}", (bw - 0.012, bh - 0.014, bd - 0.015), (bx, by, bz - 0.008), mats["paper"], col, bevel=0.002))
                    if slot_i % 4 == 0:
                        add(_make_box(f"BookBand_{idx}_{bay}_{slot_i}", (bw + 0.002, 0.012, 0.006), (bx, by + bh * 0.28, bz + bd * 0.5), mats["brass"], col, bevel=0.001))
                    anchors.append({"tier": idx, "bay": bay, "pos": [round(ox + bx, 3), round(oy + by, 3), round(oz + bz, 3)]})
                    cursor_x += bw + rng.uniform(0.004, 0.012)
                    slot_i += 1
                    if cursor_x > end_x - 0.14 and rng.random() < 0.35:
                        break

    return root, anchors


def build_reading_desk_set(col, mats, origin=(2.5, 0, 0.4)):
    """Light, sculpted sci-fi reading desk: matte ceramic cantilevered base, warm Nordic oak top,
    holographic dual-pane HUD display, minimalist warm arc lamp, and grey-fabric ergonomic chair."""
    ox, oy, oz = origin
    root = bpy.data.objects.new("Mod_ReadingDeskSet", None)
    root.location = (ox, oy, oz)
    _link(root, col)

    def add(obj):
        obj.parent = root
        return obj

    # Warm oak top framed by light aero-ceramic bezel + subtle cyan touch-edge strip
    add(_make_box("Desk_Top_Wood", (1.84, 0.044, 0.86), (0, 0.75, 0), mats["wood"], col, bevel=0.012, segs=3))
    add(_make_box("Desk_Shell_Ceramic", (1.94, 0.052, 0.94), (0, 0.732, 0), mats["ceramic"], col, bevel=0.018, segs=3))
    add(_make_box("Desk_TouchStrip", (0.55, 0.006, 0.014), (0.42, 0.774, 0.38), mats["led_cyan"], col, bevel=0.001))

    # Sculpted light-ceramic cantilevered legs
    for side in (-1, 1):
        lx = side * 0.78
        add(_make_box(f"Desk_Leg_{side}", (0.08, 0.70, 0.48), (lx, 0.36, -0.06), mats["ceramic"], col, bevel=0.020, segs=3))
        add(_make_box(f"Desk_Foot_{side}", (0.10, 0.032, 0.76), (lx, 0.016, 0), mats["slate"], col, bevel=0.008))
        add(_make_box(f"Desk_LegGlow_{side}", (0.014, 0.44, 0.016), (lx + side * 0.038, 0.38, 0.17), mats["led_cyan"], col, bevel=0.002))
    add(_make_box("Desk_Beam", (1.48, 0.12, 0.05), (0, 0.52, -0.22), mats["slate"], col, bevel=0.008))
    add(_make_box("Desk_UnderLED", (1.26, 0.010, 0.014), (0, 0.455, -0.22), mats["led_warm"], col, bevel=0.001))

    # Minimalist brushed-brass & ceramic cantilevered reading lamp
    add(_make_cyl("Lamp_Base", 0.09, 0.026, (-0.68, 0.785, -0.24), mats["brass"], col, bevel=0.006))
    add(_make_box("Lamp_Stem", (0.022, 0.42, 0.022), (-0.68, 0.99, -0.26), mats["ceramic"], col, bevel=0.004, rot=(0.14, 0, 0)))
    add(_make_box("Lamp_Arm", (0.34, 0.022, 0.040), (-0.54, 1.19, -0.18), mats["ceramic"], col, bevel=0.005, rot=(0, 0, -0.16)))
    add(_make_box("Lamp_Emitter", (0.28, 0.010, 0.028), (-0.54, 1.176, -0.18), mats["led_warm"], col, bevel=0.001, rot=(0, 0, -0.16)))

    # Floating Dual-Pane Holographic Reading Terminal (right side) + Open Book (center)
    add(_make_box("Holo_EmitterDock", (0.44, 0.022, 0.14), (0.48, 0.782, -0.20), mats["slate"], col, bevel=0.006))
    add(_make_box("Holo_EmitterLine", (0.38, 0.008, 0.012), (0.48, 0.794, -0.17), mats["led_cyan"], col, bevel=0.001))
    add(_make_box("Holo_MainScreen", (0.46, 0.29, 0.008), (0.48, 0.98, -0.22), mats["holo_ui"], col, bevel=0.002, rot=(-0.22, -0.18, 0)))
    add(_make_box("Holo_SideWidget", (0.18, 0.20, 0.006), (0.82, 0.95, -0.14), mats["holo_ui"], col, bevel=0.002, rot=(-0.18, -0.45, 0)))
    add(_make_box("Desk_Book_Cover", (0.42, 0.022, 0.30), (-0.08, 0.782, 0.06), mats["book_navy"], col, bevel=0.004, rot=(0, 0.08, 0)))
    add(_make_box("Desk_Book_Pages", (0.39, 0.028, 0.27), (-0.08, 0.792, 0.06), mats["paper"], col, bevel=0.003, rot=(0, 0.08, 0)))

    # Light Ceramic + Cool-Grey Fabric Swivel Chair
    cx, cz = 0.05, 0.88
    add(_make_cyl("Chair_BaseHub", 0.04, 0.32, (cx, 0.24, cz), mats["titanium"], col, bevel=0.006))
    for i in range(5):
        ang = i * (2 * math.pi / 5)
        add(_make_box(f"Chair_Leg_{i}", (0.036, 0.026, 0.32), (cx + math.sin(ang) * 0.16, 0.055, cz + math.cos(ang) * 0.16), mats["ceramic"], col, bevel=0.006, rot=(0, ang, 0)))
    add(_make_box("Chair_SeatShell", (0.54, 0.055, 0.50), (cx, 0.43, cz), mats["ceramic"], col, bevel=0.018, rot=(0, -0.18, 0)))
    add(_make_box("Chair_SeatCushion", (0.49, 0.065, 0.46), (cx, 0.47, cz), mats["upholstery"], col, bevel=0.022, segs=3, rot=(0, -0.18, 0)))
    add(_make_box("Chair_BackShell", (0.50, 0.54, 0.052), (cx - 0.04, 0.78, cz + 0.23), mats["ceramic"], col, bevel=0.018, rot=(0.16, -0.18, 0)))
    add(_make_box("Chair_BackCushion", (0.45, 0.46, 0.052), (cx - 0.03, 0.78, cz + 0.20), mats["upholstery"], col, bevel=0.020, segs=3, rot=(0.16, -0.18, 0)))
    for side in (-1, 1):
        add(_make_box(f"Chair_Arm_{side}", (0.042, 0.032, 0.34), (cx + side * 0.26, 0.63, cz + 0.03), mats["ceramic"], col, bevel=0.010, rot=(0, -0.18, 0)))

    return root


def build_holographic_kiosk(col, mats, origin=(-0.35, 0.0, 1.35)):
    """Interactive Holographic Archive Search & Star-Map Pedestal:
    sculpted ceramic pedestal, glowing emitter ring, floating multi-ring holographic star core,
    and angled translucent catalog search interface."""
    ox, oy, oz = origin
    root = bpy.data.objects.new("Mod_HoloArchiveKiosk", None)
    root.location = (ox, oy, oz)
    _link(root, col)

    def add(obj):
        obj.parent = root
        return obj

    # Base plinth + glowing floor projection ring
    add(_make_cyl("Kiosk_FloorRing", 0.58, 0.018, (0, 0.009, 0), mats["slate"], col, verts=48, bevel=0.004))
    add(_make_torus("Kiosk_FloorGlow", 0.55, 0.010, (0, 0.022, 0), mats["led_cyan"], col, rot=(math.pi / 2, 0, 0)))

    # Sculpted ceramic column + angled console deck
    add(_make_cyl("Kiosk_Pedestal", 0.28, 0.88, (0, 0.45, 0), mats["ceramic"], col, verts=32, bevel=0.018))
    add(_make_cyl("Kiosk_Collar", 0.36, 0.08, (0, 0.90, 0), mats["slate"], col, verts=48, bevel=0.012))
    add(_make_torus("Kiosk_EmitterRing", 0.31, 0.014, (0, 0.955, 0), mats["led_cyan"], col, rot=(math.pi / 2, 0, 0)))

    # Floating holographic orbital star-map sculpture above pedestal (y = 1.48)
    add(_make_torus("Holo_Orbit_1", 0.34, 0.009, (0, 1.48, 0), mats["holo_beam"], col, rot=(0.45, 0.32, 0.15)))
    add(_make_torus("Holo_Orbit_2", 0.26, 0.008, (0, 1.48, 0), mats["holo_beam"], col, rot=(-0.62, 0.55, 0.25)))
    add(_make_torus("Holo_Orbit_3", 0.18, 0.007, (0, 1.48, 0), mats["led_warm"], col, rot=(1.15, -0.20, 0.40)))

    # Central glowing data crystal (octahedron-like low-poly sphere)
    bpy.ops.mesh.primitive_ico_sphere_add(subdivisions=1, radius=0.085)
    core = bpy.context.active_object
    core.name = "Holo_StarCore"
    for c in list(core.users_collection):
        c.objects.unlink(core)
    col.objects.link(core)
    core.location = (0, 1.48, 0)
    core.data.materials.append(mats["holo_beam"])
    add(core)

    # Vertical light-beam cone / data pillars rising from emitter
    for i in range(6):
        ang = i * (2 * math.pi / 6)
        add(_make_box(f"Holo_DataBar_{i}", (0.010, 0.24 + (i % 3) * 0.08, 0.010), (math.cos(ang) * 0.24, 1.14, math.sin(ang) * 0.24), mats["holo_beam"], col, bevel=0.001))

    # Floating angled holographic touch interface facing the player
    add(_make_box("Kiosk_TouchUI", (0.58, 0.32, 0.008), (0, 1.08, 0.42), mats["holo_ui"], col, bevel=0.002, rot=(-0.55, 0, 0)))
    add(_make_box("Kiosk_TouchRim", (0.60, 0.010, 0.012), (0, 0.96, 0.51), mats["led_cyan"], col, bevel=0.001, rot=(-0.55, 0, 0)))

    return root


def build_elevator_cabin(col, mats, origin=(0, 0, 0)):
    """Panoramic glass & ceramic sci-fi elevator cabin (2.5m W x 2.5m D x 2.85m H).
    Origin is at cabin floor center (y=0). Front (+Z) is open entry toward atrium."""
    ox, oy, oz = origin
    root = bpy.data.objects.new("Mod_ElevatorCabin", None)
    root.location = (ox, oy, oz)
    _link(root, col)

    def add(obj):
        obj.parent = root
        return obj

    W, D, H = 2.50, 2.50, 2.85
    # Floor platform + recessed cyan perimeter strip
    add(_make_box("Elev_Floor", (W, 0.14, D), (0, -0.07, 0), mats["slate"], col, bevel=0.015))
    add(_make_box("Elev_FloorInlay", (W - 0.34, 0.012, D - 0.34), (0, 0.005, 0), mats["concrete"], col, bevel=0.004))
    for side in (-1, 1):
        add(_make_box(f"Elev_FloorGlowX_{side}", (W - 0.24, 0.010, 0.016), (0, 0.008, side * (D / 2 - 0.10)), mats["led_cyan"], col, bevel=0.001))
        add(_make_box(f"Elev_FloorGlowZ_{side}", (0.016, 0.010, D - 0.24), (side * (W / 2 - 0.10), 0.008, 0), mats["led_cyan"], col, bevel=0.001))

    # Canopy roof with soft luminous sky-panel ceiling
    add(_make_box("Elev_Roof", (W + 0.06, 0.18, D + 0.06), (0, H + 0.09, 0), mats["ceramic"], col, bevel=0.022))
    add(_make_box("Elev_RoofLight", (W - 0.65, 0.02, D - 0.65), (0, H - 0.005, 0), mats["sky_panel"], col, bevel=0.004))

    # 4 corner ceramic structural pillars
    for sx in (-1, 1):
        for sz in (-1, 1):
            add(_make_box(f"Elev_Post_{sx}_{sz}", (0.14, H, 0.14), (sx * (W / 2 - 0.08), H / 2, sz * (D / 2 - 0.08)), mats["ceramic"], col, bevel=0.018))
            add(_make_box(f"Elev_PostTrim_{sx}_{sz}", (0.018, H - 0.3, 0.018), (sx * (W / 2 - 0.15), H / 2, sz * (D / 2 - 0.15)), mats["brass"], col, bevel=0.003))

    # Panoramic glass side & back walls + interior handrails
    add(_make_box("Elev_GlassBack", (W - 0.26, H - 0.22, 0.024), (0, H / 2, -D / 2 + 0.06), mats["glass"], col, bevel=0.002))
    for sx in (-1, 1):
        add(_make_box(f"Elev_GlassSide_{sx}", (0.024, H - 0.22, D - 0.26), (sx * (W / 2 - 0.06), H / 2, 0), mats["glass"], col, bevel=0.002))
        add(_make_box(f"Elev_Handrail_{sx}", (0.038, 0.032, D - 0.50), (sx * (W / 2 - 0.16), 0.96, 0), mats["brass"], col, bevel=0.008))

    # Interior holographic floor-selector console on right front pillar
    add(_make_box("Elev_PanelBody", (0.04, 0.56, 0.26), (W / 2 - 0.18, 1.28, D / 2 - 0.34), mats["slate"], col, bevel=0.008))
    add(_make_box("Elev_PanelScreen", (0.012, 0.46, 0.20), (W / 2 - 0.205, 1.28, D / 2 - 0.34), mats["holo_ui"], col, bevel=0.002))
    for fi in range(3):
        add(_make_box(f"Elev_Btn_{fi}", (0.014, 0.045, 0.08), (W / 2 - 0.212, 1.14 + fi * 0.12, D / 2 - 0.34), mats["led_cyan"], col, bevel=0.002))

    return root


def build_secret_vault_door(col, mats, origin=(0, 0, 0)):
    """Sci-fi circular-iris / split-leaf vault portal leading to 3F Secret Archive Room.
    Door_Leaf_Left and Door_Leaf_Right are named separately so frontend can animate them sliding apart."""
    ox, oy, oz = origin
    root = bpy.data.objects.new("Mod_SecretVaultDoor", None)
    root.location = (ox, oy, oz)
    _link(root, col)

    def add(obj):
        obj.parent = root
        return obj

    # Heavy chamfered outer portal frame (3.2m W x 3.0m H)
    add(_make_box("Door_FrameL", (0.42, 3.0, 0.48), (-1.40, 1.50, 0), mats["slate"], col, bevel=0.025))
    add(_make_box("Door_FrameR", (0.42, 3.0, 0.48), (1.40, 1.50, 0), mats["slate"], col, bevel=0.025))
    add(_make_box("Door_FrameTop", (3.22, 0.44, 0.50), (0, 2.86, 0), mats["ceramic"], col, bevel=0.025))
    add(_make_box("Door_HeaderHolo", (1.60, 0.14, 0.016), (0, 2.86, 0.26), mats["holo_ui"], col, bevel=0.002))

    # Left & Right sliding security leaves (named cleanly for runtime animation)
    leaf_l = _make_box("Door_Leaf_Left", (1.18, 2.64, 0.18), (-0.59, 1.32, 0), mats["ceramic"], col, bevel=0.018)
    leaf_r = _make_box("Door_Leaf_Right", (1.18, 2.64, 0.18), (0.59, 1.32, 0), mats["ceramic"], col, bevel=0.018)
    add(leaf_l)
    add(leaf_r)

    # Brass & cyan lock-seal emblem centered across seam
    add(_make_torus("Door_LockRing", 0.34, 0.024, (0, 1.42, 0.11), mats["brass"], col, rot=(0, 0, 0)))
    add(_make_torus("Door_LockGlow", 0.24, 0.014, (0, 1.42, 0.12), mats["led_cyan"], col, rot=(0, 0, 0)))

    # Side keypad pedestal
    add(_make_box("Door_Keypad", (0.24, 0.38, 0.08), (1.40, 1.32, 0.26), mats["slate"], col, bevel=0.008))
    add(_make_box("Door_KeypadUI", (0.18, 0.26, 0.012), (1.40, 1.34, 0.305), mats["holo_ui"], col, bevel=0.002))

    return root


def build_atrium_holo_core(col, mats, origin=(0, 0, 0)):
    """Monumental suspended holographic astrolabe spanning the central 3-story atrium."""
    ox, oy, oz = origin
    root = bpy.data.objects.new("Mod_AtriumHoloCore", None)
    root.location = (ox, oy, oz)
    _link(root, col)

    def add(obj):
        obj.parent = root
        return obj

    # 1F floor emitter plinth (low profile, walk around it)
    add(_make_cyl("Core_BaseOuter", 2.8, 0.22, (0, 0.11, 0), mats["ceramic"], col, verts=64, bevel=0.02))
    add(_make_cyl("Core_BaseInner", 2.1, 0.34, (0, 0.20, 0), mats["slate"], col, verts=64, bevel=0.018))
    add(_make_torus("Core_BaseGlow", 2.25, 0.032, (0, 0.38, 0), mats["led_cyan"], col, rot=(math.pi / 2, 0, 0)))
    add(_make_torus("Core_BaseBrass", 2.72, 0.025, (0, 0.24, 0), mats["brass"], col, rot=(math.pi / 2, 0, 0)))

    # Floating holographic astrolabe rings centered at y = 7.6 (visible from 1F, 2F, and 3F)
    cy = 7.6
    add(_make_torus("Core_Ring_Outer", 3.4, 0.065, (0, cy, 0), mats["brass"], col, rot=(0.42, 0.28, 0.12), major_seg=96))
    add(_make_torus("Core_Ring_MidCyan", 2.75, 0.045, (0, cy, 0), mats["holo_beam"], col, rot=(-0.55, 0.48, 0.35), major_seg=96))
    add(_make_torus("Core_Ring_Inner", 2.05, 0.040, (0, cy, 0), mats["holo_beam"], col, rot=(1.05, -0.35, 0.22), major_seg=72))
    add(_make_torus("Core_Ring_Equatorial", 3.85, 0.028, (0, cy, 0), mats["led_cyan"], col, rot=(math.pi / 2, 0, 0), major_seg=96))

    # Central suspended luminous polyhedron core
    bpy.ops.mesh.primitive_ico_sphere_add(subdivisions=2, radius=0.92)
    sph = bpy.context.active_object
    sph.name = "Core_StarNucleus"
    for c in list(sph.users_collection):
        c.objects.unlink(sph)
    col.objects.link(sph)
    sph.location = (0, cy, 0)
    sph.data.materials.append(mats["holo_beam"])
    add(sph)

    # Vertical delicate light filaments rising from plinth through core toward dome
    for i in range(8):
        ang = i * (2 * math.pi / 8)
        add(_make_box(f"Core_BeamStrand_{i}", (0.022, 12.2, 0.022), (math.cos(ang) * 1.65, 6.6, math.sin(ang) * 1.65), mats["holo_beam"], col, bevel=0.002))

    return root


def build_quiet_reading_pod(col, mats, origin=(0, 0, 0)):
    """Semi-enclosed acoustic sci-fi reading alcove pod for 3F Dome Lounge:
    curved ceramic privacy shell, warm wood side table, plush lounge chair, and personal holo reader."""
    ox, oy, oz = origin
    root = bpy.data.objects.new("Mod_QuietPod", None)
    root.location = (ox, oy, oz)
    _link(root, col)

    def add(obj):
        obj.parent = root
        return obj

    # Acoustic floor platform
    add(_make_cyl("Pod_Floor", 1.55, 0.08, (0, 0.04, 0), mats["slate"], col, verts=48, bevel=0.015))
    add(_make_torus("Pod_FloorGlow", 1.52, 0.012, (0, 0.085, 0), mats["led_warm"], col, rot=(math.pi / 2, 0, 0)))

    # Semi-circular privacy walnut acoustic ribs around rear (-Z)
    for i in range(-4, 5):
        ang = i * 0.24
        rx = math.sin(ang) * 1.38
        rz = -math.cos(ang) * 1.38
        add(_make_box(f"Pod_ShellRib_{i}", (0.28, 2.05, 0.09), (rx, 1.08, rz), mats["wood"], col, bevel=0.018, rot=(0, -ang, 0)))
    add(_make_box("Pod_RearCoveLED", (1.6, 0.018, 0.025), (0, 2.02, -1.28), mats["led_warm"], col, bevel=0.002))

    # Lounge armchair facing +Z (toward dome view)
    add(_make_box("Pod_ChairBase", (0.76, 0.14, 0.72), (0, 0.20, -0.35), mats["ceramic"], col, bevel=0.025))
    add(_make_box("Pod_Seat", (0.72, 0.14, 0.68), (0, 0.36, -0.32), mats["upholstery"], col, bevel=0.035, segs=3))
    add(_make_box("Pod_Back", (0.70, 0.74, 0.14), (0, 0.78, -0.66), mats["upholstery"], col, bevel=0.035, segs=3, rot=(-0.22, 0, 0)))
    for side in (-1, 1):
        add(_make_box(f"Pod_Arm_{side}", (0.10, 0.34, 0.64), (side * 0.38, 0.44, -0.34), mats["ceramic"], col, bevel=0.020))

    # Personal side console table + floating holo book screen
    add(_make_cyl("Pod_TableStem", 0.05, 0.56, (0.68, 0.34, 0.12), mats["brass"], col, bevel=0.006))
    add(_make_cyl("Pod_TableTop", 0.32, 0.036, (0.68, 0.64, 0.12), mats["wood"], col, bevel=0.008))
    add(_make_box("Pod_HoloReader", (0.40, 0.28, 0.008), (0.68, 0.86, 0.12), mats["holo_ui"], col, bevel=0.002, rot=(-0.20, -0.55, 0)))

    return root
