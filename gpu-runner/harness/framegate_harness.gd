extends SceneTree
## FrameGate benchmark harness (Godot 4.3+).
##
## Injected by gpu-runner into the project under test and started as the main loop:
##   godot4 --path <project> --rendering-driver vulkan --fixed-fps 60 --disable-vsync \
##     --resolution 1920x1080 -s res://.framegate/framegate_harness.gd -- \
##     --scene=res://main.tscn --warmup=120 --frames=600 --capture=150,450 --out=/tmp/out
##
## --fixed-fps makes simulation time deterministic (constant delta per frame) while
## frames are still rendered as fast as the GPU allows, so:
##   * wall-clock frame times are a real performance measurement,
##   * frame N shows the same simulation state on every run -> pixel diff is meaningful.
##
## Writes <out>/bench.json and <out>/capture_<frame>.png, then quits.
## Exit codes: 0 ok, 2 scene load failure, 3 capture/write failure.

var _cfg := {}
var _frame := 0
var _last_us := 0
var _frame_times_ms: PackedFloat64Array = PackedFloat64Array()
var _gpu_times_ms: PackedFloat64Array = PackedFloat64Array()
var _cpu_times_ms: PackedFloat64Array = PackedFloat64Array()
var _captures: Array = []
var _pending_capture := -1
var _vp_rid: RID
var _peak_video_mem := 0.0
var _warmup := 120
var _frames := 600
var _capture_frames: Array = []
var _out_dir := "user://framegate"
var _start_us := 0
var _finished := false


func _initialize() -> void:
	for a in OS.get_cmdline_user_args():
		if a.begins_with("--") and a.contains("="):
			var kv := a.substr(2).split("=", true, 1)
			_cfg[kv[0]] = kv[1]

	_warmup = int(_cfg.get("warmup", "120"))
	_frames = int(_cfg.get("frames", "600"))
	_out_dir = String(_cfg.get("out", "user://framegate"))
	DirAccess.make_dir_recursive_absolute(_out_dir)
	for f in String(_cfg.get("capture", "")).split(",", false):
		_capture_frames.append(int(f))
	if _capture_frames.is_empty():
		_capture_frames.append(_warmup)

	var scene_path := String(_cfg.get("scene", ""))
	if scene_path == "":
		scene_path = String(ProjectSettings.get_setting("application/run/main_scene", ""))
	var packed: PackedScene = load(scene_path) if scene_path != "" else null
	if packed == null:
		_write_result({"ok": false, "error": "Cannot load scene '%s'" % scene_path})
		quit(2)
		return
	root.add_child(packed.instantiate())

	_vp_rid = root.get_viewport_rid()
	RenderingServer.viewport_set_measure_render_time(_vp_rid, true)
	process_frame.connect(_on_process_frame)
	RenderingServer.frame_post_draw.connect(_on_frame_post_draw)
	_start_us = Time.get_ticks_usec()
	print("[FrameGateHarness] scene=%s warmup=%d frames=%d captures=%s out=%s" % [
		scene_path, _warmup, _frames, str(_capture_frames), _out_dir])


func _on_process_frame() -> void:
	if _finished:
		return
	var now := Time.get_ticks_usec()
	if _last_us > 0 and _frame > _warmup:
		_frame_times_ms.append((now - _last_us) / 1000.0)
		_gpu_times_ms.append(RenderingServer.viewport_get_measured_render_time_gpu(_vp_rid))
		_cpu_times_ms.append(
			RenderingServer.viewport_get_measured_render_time_cpu(_vp_rid)
			+ RenderingServer.get_frame_setup_time_cpu())
	_last_us = now
	_peak_video_mem = max(_peak_video_mem, Performance.get_monitor(Performance.RENDER_VIDEO_MEM_USED))

	if _capture_frames.has(_frame):
		_pending_capture = _frame

	_frame += 1
	if _frame > _warmup + _frames and _pending_capture < 0:
		_finish()


func _on_frame_post_draw() -> void:
	if _pending_capture < 0 or _finished:
		return
	var img := root.get_texture().get_image()
	var path := _out_dir.path_join("capture_%d.png" % _pending_capture)
	var err := img.save_png(path)
	if err != OK:
		push_error("FrameGate capture failed: %s" % error_string(err))
	else:
		_captures.append({"frame": _pending_capture, "path": path,
			"width": img.get_width(), "height": img.get_height()})
	_pending_capture = -1
	# The GPU readback + PNG encode above takes hundreds of ms; restart the frame clock so it is
	# not booked as a rendering hitch on the next frame (it dragged 1% low to ~4 FPS on an L4).
	_last_us = Time.get_ticks_usec()


func _finish() -> void:
	_finished = true
	var driver := ""
	if OS.has_method("get_current_rendering_driver_name"):
		driver = OS.call("get_current_rendering_driver_name")
	var result := {
		"ok": true,
		"engine": Engine.get_version_info().get("string", ""),
		"adapterName": RenderingServer.get_video_adapter_name(),
		"adapterVendor": RenderingServer.get_video_adapter_vendor(),
		"adapterApiVersion": RenderingServer.get_video_adapter_api_version(),
		"driverInfo": OS.get_video_adapter_driver_info(),
		"renderingDriver": driver,
		"viewport": [root.size.x, root.size.y],
		"warmupFrames": _warmup,
		"measuredFrames": _frame_times_ms.size(),
		"wallTimeSec": (Time.get_ticks_usec() - _start_us) / 1000000.0,
		"frameTimesMs": _frame_times_ms,
		"gpuTimesMs": _gpu_times_ms,
		"cpuTimesMs": _cpu_times_ms,
		"peakVideoMemBytes": _peak_video_mem,
		"captures": _captures,
	}
	if not _write_result(result):
		quit(3)
		return
	quit(0)


func _write_result(data: Dictionary) -> bool:
	var f := FileAccess.open(_out_dir.path_join("bench.json"), FileAccess.WRITE)
	if f == null:
		push_error("FrameGate cannot write bench.json: %s" % error_string(FileAccess.get_open_error()))
		return false
	f.store_string(JSON.stringify(data))
	f.close()
	return true
