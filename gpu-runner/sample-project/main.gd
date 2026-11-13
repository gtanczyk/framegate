extends Node3D
## Procedural harbor scene used as a deterministic GPU benchmark.
## Everything is generated from constants so baseline vs candidate renders differ
## only when the code/assets in this project actually change.

const CRATE_GRID := 40          # CRATE_GRID^2 instanced crates (MultiMesh)
const CRANE_COUNT := 12
const LIGHT_COUNT := 24         # omni lights on the pier
const CAMERA_LOOP_SEC := 12.0
const WATER_RAYMARCH_STEPS := 24

var _camera: Camera3D
var _t := 0.0

func _ready() -> void:
	_build_environment()
	_build_water()
	_build_pier()
	_build_crates()
	_build_cranes()
	_build_lights()
	_camera = Camera3D.new()
	_camera.fov = 62.0
	_camera.far = 600.0
	add_child(_camera)
	_camera.make_current()
	_update_camera()

func _process(delta: float) -> void:
	_t += delta
	_update_camera()

func _update_camera() -> void:
	var a := TAU * fmod(_t, CAMERA_LOOP_SEC) / CAMERA_LOOP_SEC
	var pos := Vector3(cos(a) * 72.0, 24.0 + sin(a * 2.0) * 5.0, sin(a) * 72.0)
	_camera.position = pos
	_camera.look_at(Vector3(0, 2, 0), Vector3.UP)

func _build_environment() -> void:
	var env := Environment.new()
	var sky := Sky.new()
	var sky_mat := ProceduralSkyMaterial.new()
	sky_mat.sky_top_color = Color(0.18, 0.32, 0.55)
	sky_mat.sky_horizon_color = Color(0.75, 0.62, 0.5)
	sky_mat.ground_horizon_color = Color(0.3, 0.3, 0.32)
	sky.sky_material = sky_mat
	env.background_mode = Environment.BG_SKY
	env.sky = sky
	env.tonemap_mode = Environment.TONE_MAPPER_FILMIC
	env.ssao_enabled = true
	env.ssr_enabled = true
	env.glow_enabled = true
	env.fog_enabled = true
	env.fog_density = 0.004
	var we := WorldEnvironment.new()
	we.environment = env
	add_child(we)

	var sun := DirectionalLight3D.new()
	sun.rotation_degrees = Vector3(-38, 35, 0)
	sun.light_energy = 1.2
	sun.shadow_enabled = true
	sun.directional_shadow_max_distance = 180.0
	add_child(sun)

func _build_water() -> void:
	var plane := PlaneMesh.new()
	plane.size = Vector2(400, 400)
	plane.subdivide_width = 256
	plane.subdivide_depth = 256
	var mat := ShaderMaterial.new()
	mat.shader = load("res://water.gdshader")
	mat.set_shader_parameter("RAYMARCH_STEPS", WATER_RAYMARCH_STEPS)
	var mi := MeshInstance3D.new()
	mi.mesh = plane
	mi.material_override = mat
	add_child(mi)

func _build_pier() -> void:
	var box := BoxMesh.new()
	box.size = Vector3(70, 1.5, 24)
	var mat := StandardMaterial3D.new()
	mat.albedo_color = Color(0.36, 0.33, 0.3)
	mat.roughness = 0.85
	box.material = mat
	var mi := MeshInstance3D.new()
	mi.mesh = box
	mi.position = Vector3(0, 0.6, 0)
	add_child(mi)

func _build_crates() -> void:
	var box := BoxMesh.new()
	box.size = Vector3(1.4, 1.4, 1.4)
	var mat := StandardMaterial3D.new()
	mat.albedo_color = Color(0.7, 0.42, 0.16)
	mat.roughness = 0.6
	mat.metallic = 0.2
	box.material = mat
	var mm := MultiMesh.new()
	mm.transform_format = MultiMesh.TRANSFORM_3D
	mm.use_colors = true
	mm.mesh = box
	mm.instance_count = CRATE_GRID * CRATE_GRID
	var i := 0
	for x in CRATE_GRID:
		for z in CRATE_GRID:
			var h := 1 + int(abs(sin(x * 12.9898 + z * 78.233)) * 3.0)
			var pos := Vector3(-30 + x * 1.5, 1.35 + (h - 1) * 0.7, -10 + z * 0.5)
			mm.set_instance_transform(i, Transform3D(Basis.IDENTITY.scaled(Vector3(1, h * 0.5, 0.35)), pos))
			mm.set_instance_color(i, Color.from_hsv(fmod(x * 0.07 + z * 0.013, 1.0), 0.55, 0.8))
			i += 1
	mat.vertex_color_use_as_albedo = true
	var mmi := MultiMeshInstance3D.new()
	mmi.multimesh = mm
	add_child(mmi)

func _build_cranes() -> void:
	var mat := StandardMaterial3D.new()
	mat.albedo_color = Color(0.85, 0.7, 0.1)
	mat.metallic = 0.6
	mat.roughness = 0.35
	for c in CRANE_COUNT:
		var root := Node3D.new()
		root.position = Vector3(-33 + c * 6.0, 1.2, 11)
		add_child(root)
		var mast := MeshInstance3D.new()
		var mast_mesh := CylinderMesh.new()
		mast_mesh.top_radius = 0.4
		mast_mesh.bottom_radius = 0.6
		mast_mesh.height = 18
		mast_mesh.material = mat
		mast.mesh = mast_mesh
		mast.position.y = 9
		root.add_child(mast)
		var boom := MeshInstance3D.new()
		var boom_mesh := BoxMesh.new()
		boom_mesh.size = Vector3(0.6, 0.6, 16)
		boom_mesh.material = mat
		boom.mesh = boom_mesh
		boom.position = Vector3(0, 17.5, -5)
		root.add_child(boom)

func _build_lights() -> void:
	for l in LIGHT_COUNT:
		var omni := OmniLight3D.new()
		omni.position = Vector3(-34 + l * 3.0, 4.0, -11.5)
		omni.light_color = Color.from_hsv(fmod(l * 0.11, 1.0), 0.5, 1.0)
		omni.light_energy = 2.0
		omni.omni_range = 9.0
		omni.shadow_enabled = l % 4 == 0
		add_child(omni)
