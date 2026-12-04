import bpy


def _new_mat(name: str):
    mat = bpy.data.materials.get(name)
    if mat is None:
        mat = bpy.data.materials.new(name=name)
    mat.use_nodes = True
    nt = mat.node_tree
    nt.nodes.clear()
    out = nt.nodes.new("ShaderNodeOutputMaterial")
    out.location = (600, 0)
    bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
    bsdf.location = (250, 0)
    nt.links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])
    return mat, nt, bsdf, out


def _add_noise_detail(nt, bsdf, base_rough: float, rough_var: float, scale: float, bump_strength: float, detail: float = 8.0):
    tex_coord = nt.nodes.new("ShaderNodeTexCoord")
    noise = nt.nodes.new("ShaderNodeTexNoise")
    noise.inputs["Scale"].default_value = scale
    noise.inputs["Detail"].default_value = detail
    noise.inputs["Roughness"].default_value = 0.6
    nt.links.new(tex_coord.outputs["Object"], noise.inputs["Vector"])

    mr = nt.nodes.new("ShaderNodeMapRange")
    mr.inputs["From Min"].default_value = 0.25
    mr.inputs["From Max"].default_value = 0.75
    mr.inputs["To Min"].default_value = max(0.02, base_rough - rough_var)
    mr.inputs["To Max"].default_value = min(0.98, base_rough + rough_var)
    nt.links.new(noise.outputs["Fac"], mr.inputs["Value"])
    nt.links.new(mr.outputs["Result"], bsdf.inputs["Roughness"])

    if bump_strength > 0.0:
        bump = nt.nodes.new("ShaderNodeBump")
        bump.inputs["Strength"].default_value = bump_strength
        bump.inputs["Distance"].default_value = 0.006
        nt.links.new(noise.outputs["Fac"], bump.inputs["Height"])
        nt.links.new(bump.outputs["Normal"], bsdf.inputs["Normal"])
    return tex_coord, noise


def create_material_library():
    """Observatory Sanctuary Palette (glTF-native Principled BSDF values — no unexportable ColorRamps):
    Deep anodized slate-bronze architecture, warm smoked walnut wood, burnished champagne brass,
    cognac leather upholstery, clear architectural glass, and calibrated 2700K / cyan accents."""
    mats = {}

    # 1. Honed Slate Floor
    mat, _, bsdf, _ = _new_mat("Mat_MicroConcrete")
    bsdf.inputs["Base Color"].default_value = (0.09, 0.115, 0.145, 1.0)
    bsdf.inputs["Metallic"].default_value = 0.04
    bsdf.inputs["Roughness"].default_value = 0.62
    mats["concrete"] = mat

    # 2. Deep Anodized Slate-Bronze (primary bookshelf frames, desk bezels, kiosk shells)
    mat, _, bsdf, _ = _new_mat("Mat_AeroCeramic")
    bsdf.inputs["Base Color"].default_value = (0.055, 0.068, 0.085, 1.0)
    bsdf.inputs["Metallic"].default_value = 0.28
    bsdf.inputs["Roughness"].default_value = 0.44
    mats["ceramic"] = mat

    # 3. Deep Observatory Charcoal (plinths, back panels, structural beams)
    mat, _, bsdf, _ = _new_mat("Mat_SlateComposite")
    bsdf.inputs["Base Color"].default_value = (0.026, 0.034, 0.046, 1.0)
    bsdf.inputs["Metallic"].default_value = 0.22
    bsdf.inputs["Roughness"].default_value = 0.50
    mats["slate"] = mat

    # 4. Satin Pewter-Titanium (hardware, mullions, elevator frames)
    mat, _, bsdf, _ = _new_mat("Mat_SatinTitanium")
    bsdf.inputs["Base Color"].default_value = (0.26, 0.30, 0.35, 1.0)
    bsdf.inputs["Metallic"].default_value = 0.72
    bsdf.inputs["Roughness"].default_value = 0.32
    mats["titanium"] = mat

    # 5. Burnished Champagne Brass (inlays, shelf lips, lamp bases, handrails)
    mat, _, bsdf, _ = _new_mat("Mat_ChampagneBrass")
    bsdf.inputs["Base Color"].default_value = (0.68, 0.50, 0.24, 1.0)
    bsdf.inputs["Metallic"].default_value = 0.90
    bsdf.inputs["Roughness"].default_value = 0.24
    mats["brass"] = mat

    # 6. Warm Smoked Walnut (desk tops, bookshelf decks & acoustic slats, quiet pod ribs)
    mat, _, bsdf, _ = _new_mat("Mat_WarmOak")
    bsdf.inputs["Base Color"].default_value = (0.125, 0.065, 0.034, 1.0)
    bsdf.inputs["Metallic"].default_value = 0.0
    bsdf.inputs["Roughness"].default_value = 0.44
    mats["wood"] = mat

    # 7. Cognac Leather Upholstery (reading chairs & 3F lounge armchairs)
    mat, _, bsdf, _ = _new_mat("Mat_Upholstery")
    bsdf.inputs["Base Color"].default_value = (0.19, 0.09, 0.048, 1.0)
    bsdf.inputs["Metallic"].default_value = 0.0
    bsdf.inputs["Roughness"].default_value = 0.62
    mats["upholstery"] = mat

    # 8. Clear Architectural Glass (glTF-native alpha blend)
    mat, _, bsdf, _ = _new_mat("Mat_ClearGlass")
    bsdf.inputs["Base Color"].default_value = (0.58, 0.84, 0.92, 1.0)
    bsdf.inputs["Metallic"].default_value = 0.12
    bsdf.inputs["Roughness"].default_value = 0.08
    if "Alpha" in bsdf.inputs:
        bsdf.inputs["Alpha"].default_value = 0.18
    mat.blend_method = "BLEND" if hasattr(mat, "blend_method") else "HASHED"
    mats["glass"] = mat

    # 9. Translucent Holographic UI Panel (glTF-native emissive glass)
    mat, _, bsdf, _ = _new_mat("Mat_HoloUI")
    bsdf.inputs["Base Color"].default_value = (0.04, 0.38, 0.50, 1.0)
    bsdf.inputs["Roughness"].default_value = 0.18
    if "Emission Color" in bsdf.inputs:
        bsdf.inputs["Emission Color"].default_value = (0.14, 0.82, 0.90, 1.0)
        bsdf.inputs["Emission Strength"].default_value = 1.25
    if "Alpha" in bsdf.inputs:
        bsdf.inputs["Alpha"].default_value = 0.58
    mats["holo_ui"] = mat

    # 10. Hologram Projection Accent
    mat, _, bsdf, _ = _new_mat("Mat_HoloBeam")
    bsdf.inputs["Base Color"].default_value = (0.06, 0.55, 0.70, 1.0)
    bsdf.inputs["Roughness"].default_value = 0.2
    if "Emission Color" in bsdf.inputs:
        bsdf.inputs["Emission Color"].default_value = (0.12, 0.86, 0.94, 1.0)
        bsdf.inputs["Emission Strength"].default_value = 1.45
    if "Alpha" in bsdf.inputs:
        bsdf.inputs["Alpha"].default_value = 0.65
    mats["holo_beam"] = mat

    # 11. Diffused Architectural Light Panel
    mat, _, bsdf, _ = _new_mat("Mat_SkyPanel")
    bsdf.inputs["Base Color"].default_value = (0.88, 0.84, 0.76, 1.0)
    if "Emission Color" in bsdf.inputs:
        bsdf.inputs["Emission Color"].default_value = (0.95, 0.86, 0.72, 1.0)
        bsdf.inputs["Emission Strength"].default_value = 1.35
    mats["sky_panel"] = mat

    # 12. Warm Reading LED (2700K amber-gold)
    mat, _, bsdf, _ = _new_mat("Mat_LED_Warm")
    bsdf.inputs["Base Color"].default_value = (1.0, 0.76, 0.42, 1.0)
    if "Emission Color" in bsdf.inputs:
        bsdf.inputs["Emission Color"].default_value = (1.0, 0.66, 0.28, 1.0)
        bsdf.inputs["Emission Strength"].default_value = 1.65
    mats["led_warm"] = mat

    # 13. Starlight Cyan LED (calibrated, never clips to white)
    mat, _, bsdf, _ = _new_mat("Mat_LED_Cyan")
    bsdf.inputs["Base Color"].default_value = (0.14, 0.80, 0.86, 1.0)
    if "Emission Color" in bsdf.inputs:
        bsdf.inputs["Emission Color"].default_value = (0.12, 0.82, 0.88, 1.0)
        bsdf.inputs["Emission Strength"].default_value = 1.45
    mats["led_cyan"] = mat
    # 14. Book Paper & Curated Covers
    mat, nt, bsdf, _ = _new_mat("Mat_BookPaper")
    bsdf.inputs["Base Color"].default_value = (0.84, 0.80, 0.72, 1.0)
    bsdf.inputs["Roughness"].default_value = 0.80
    mats["paper"] = mat

    for key, rgba in [
        ("book_teal", (0.14, 0.36, 0.42, 1.0)),
        ("book_navy", (0.12, 0.21, 0.36, 1.0)),
        ("book_slate", (0.26, 0.32, 0.38, 1.0)),
        ("book_ochre", (0.52, 0.38, 0.20, 1.0)),
        ("book_rust", (0.44, 0.19, 0.16, 1.0)),
        ("book_ivory", (0.72, 0.68, 0.59, 1.0)),
        ("book_forest", (0.14, 0.32, 0.26, 1.0)),
    ]:
        mat, nt, bsdf, _ = _new_mat(f"Mat_{key}")
        bsdf.inputs["Base Color"].default_value = rgba
        bsdf.inputs["Metallic"].default_value = 0.02
        _add_noise_detail(nt, bsdf, 0.64, 0.06, 80.0, 0.025, 5.0)
        mats[key] = mat

    # 15. Secret Archive Room Warm Walnut Paneling (contrasting heritage sanctuary on 3F)
    mat, nt, bsdf, _ = _new_mat("Mat_SecretWood")
    bsdf.inputs["Base Color"].default_value = (0.14, 0.085, 0.052, 1.0)
    bsdf.inputs["Metallic"].default_value = 0.0
    _add_noise_detail(nt, bsdf, 0.44, 0.08, 12.0, 0.03, 7.0)
    mats["secret_wood"] = mat

    # 16. Secret Archive Warm Amber Carpet / Acoustic Floor
    mat, nt, bsdf, _ = _new_mat("Mat_SecretCarpet")
    bsdf.inputs["Base Color"].default_value = (0.10, 0.13, 0.17, 1.0)
    bsdf.inputs["Metallic"].default_value = 0.0
    _add_noise_detail(nt, bsdf, 0.88, 0.05, 90.0, 0.05, 8.0)
    mats["secret_carpet"] = mat

    # 17. Stair Tread Anti-Slip Slate
    mat, nt, bsdf, _ = _new_mat("Mat_StairTread")
    bsdf.inputs["Base Color"].default_value = (0.13, 0.17, 0.22, 1.0)
    bsdf.inputs["Metallic"].default_value = 0.12
    _add_noise_detail(nt, bsdf, 0.56, 0.05, 45.0, 0.04, 6.0)
    mats["stair_tread"] = mat

    # 18. Deep-Space Dome Exterior Frame (dark matte slate)
    mat, nt, bsdf, _ = _new_mat("Mat_DomeRib")
    bsdf.inputs["Base Color"].default_value = (0.18, 0.23, 0.29, 1.0)
    bsdf.inputs["Metallic"].default_value = 0.28
    _add_noise_detail(nt, bsdf, 0.38, 0.05, 16.0, 0.015, 5.0)
    mats["dome_rib"] = mat

    return mats
