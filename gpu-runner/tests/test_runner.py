"""Unit tests for the parts of the runner that do not need Godot or a GPU."""

import pathlib
import sys
import tempfile
import unittest

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))
import runner  # noqa: E402


class FrameStatsTest(unittest.TestCase):
    def test_summary_from_frame_times(self):
        times = [10.0] * 99 + [50.0]
        stats = runner.summarize_frames(times)
        self.assertEqual(stats["frames"], 100)
        self.assertAlmostEqual(stats["avgFps"], round(1000 / 10.4, 1))
        self.assertEqual(stats["onePercentLowFps"], 20.0)
        self.assertEqual(stats["maxFrameTimeMs"], 50.0)
        self.assertEqual(len(stats["fpsSeries"]), 40)

    def test_no_frames_is_an_error(self):
        with self.assertRaises(runner.RunnerError):
            runner.summarize_frames([])

    def test_spike_detection(self):
        events = runner.detect_spikes([10.0] * 50 + [40.0] + [10.0] * 50)
        self.assertEqual(len(events), 1)
        self.assertEqual(events[0]["severity"], "spike")
        self.assertEqual(events[0]["frameTimeMs"], 40.0)
        self.assertAlmostEqual(events[0]["timeSec"], 0.54)
        self.assertEqual(runner.detect_spikes([10.0] * 100)[0]["severity"], "nominal")


class PolicyTest(unittest.TestCase):
    def test_sla_overrides_are_validated(self):
        self.assertEqual(
            runner.extract_sla_overrides({"sla": {"minAvgFps": 90, "maxVisualDiffPct": 1.5}}),
            {"minAvgFps": 90.0, "maxVisualDiffPct": 1.5},
        )
        with self.assertRaises(runner.RunnerError):
            runner.extract_sla_overrides({"sla": {"minAvgFps": "fast"}})

    def test_bench_params_precedence_plan_over_yml_over_defaults(self):
        params = runner.resolve_bench_params(
            {"benchmark": {"frames": 300}},
            {"benchmark": {"frames": 900, "resolution": "1280x720", "project": "game"}},
        )
        self.assertEqual(params["frames"], 300)
        self.assertEqual(params["resolution"], "1280x720")
        self.assertEqual(params["project"], "game")
        self.assertEqual(params["warmupFrames"], 120)
        self.assertEqual(params["captureFrames"], [195, 345])

    def test_repo_policy_file(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp)
            self.assertEqual(runner.load_repo_policy(root), {})
            (root / ".framegate.yml").write_text("sla:\n  minAvgFps: 75\n")
            self.assertEqual(runner.load_repo_policy(root)["sla"]["minAvgFps"], 75)
            (root / ".framegate.yml").write_text("sla: [unclosed")
            with self.assertRaises(runner.RunnerError):
                runner.load_repo_policy(root)

    def test_repository_policy_in_this_repo_is_valid(self):
        policy = runner.load_repo_policy(pathlib.Path(__file__).resolve().parents[2])
        self.assertIn("minAvgFps", runner.extract_sla_overrides(policy))
        runner.resolve_bench_params({}, policy)


class RenderDiffTest(unittest.TestCase):
    def test_pixel_diff_and_heatmap(self):
        from PIL import Image

        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp)
            base = Image.new("RGB", (64, 64), (40, 80, 120))
            cand = base.copy()
            for x in range(16):
                for y in range(16):
                    cand.putpixel((x, y), (250, 20, 20))
            base.save(root / "a.png")
            cand.save(root / "b.png")

            same = runner.compute_render_diff(root / "a.png", root / "a.png", 12, root / "same.png")
            self.assertEqual(same["changedPixelPct"], 0.0)
            self.assertEqual(same["ssim"], 1.0)
            self.assertIsNone(same["changedBBox"])

            diff = runner.compute_render_diff(root / "a.png", root / "b.png", 12, root / "diff.png")
            self.assertEqual(diff["changedPixelPct"], 6.25)
            self.assertEqual(diff["changedBBox"], [0, 0, 15, 15])
            self.assertLess(diff["ssim"], 1.0)
            self.assertEqual(Image.open(root / "diff.png").size, (64, 64))


class SourceTest(unittest.TestCase):
    def test_finds_godot_project_and_rejects_escape(self):
        repo = pathlib.Path(__file__).resolve().parents[2]
        self.assertEqual(
            runner.find_godot_project(repo, "gpu-runner/sample-project"),
            repo / "gpu-runner" / "sample-project",
        )
        self.assertEqual(runner.find_godot_project(repo).name, "sample-project")
        with self.assertRaises(runner.RunnerError):
            runner.find_godot_project(repo, "../outside")


if __name__ == "__main__":
    unittest.main()


class DisplayTest(unittest.TestCase):
    def test_bus_id_is_converted_from_hex_to_xorg_decimal(self):
        self.assertEqual(runner.nvidia_bus_id_to_xorg("00000000:00:03.0"), "PCI:0@0:3:0")
        self.assertEqual(runner.nvidia_bus_id_to_xorg("00000000:1A:0B.1"), "PCI:26@0:11:1")
        with self.assertRaises(runner.RunnerError):
            runner.nvidia_bus_id_to_xorg("garbage")

    def test_xorg_config_is_headless_on_the_nvidia_driver(self):
        conf = runner.xorg_nvidia_config("PCI:0@0:3:0", "1920x1080", ["/x/modules", "/usr/lib/xorg/modules"])
        self.assertIn('Driver "nvidia"', conf)
        self.assertIn('BusID "PCI:0@0:3:0"', conf)
        self.assertNotIn("UseDisplayDevice", conf)
        self.assertIn("Virtual 1920 1080", conf)
        self.assertIn('ModulePath "/x/modules,/usr/lib/xorg/modules"', conf)

    def test_cpu_tier_keeps_xvfb(self):
        saved = (runner.query_nvidia_smi, runner.os.environ.pop("DISPLAY", None))
        runner.query_nvidia_smi = lambda: None
        try:
            if runner.shutil.which("xvfb-run"):
                prefix, env = runner._display_setup("1280x720")
                self.assertEqual(prefix[0], "xvfb-run")
                self.assertEqual(env, {})
        finally:
            runner.query_nvidia_smi = saved[0]
            if saved[1] is not None:
                runner.os.environ["DISPLAY"] = saved[1]

    def test_failure_logs_become_artifacts(self):
        with tempfile.TemporaryDirectory() as tmp:
            saved = (runner.WORK_DIR, runner.XORG_LOG)
            runner.WORK_DIR = pathlib.Path(tmp)
            runner.XORG_LOG = pathlib.Path(tmp) / "Xorg.99.log"
            try:
                cand = pathlib.Path(tmp) / "out" / "candidate"
                cand.mkdir(parents=True)
                (cand / "godot.log").write_text("$ godot4\n# TIMEOUT after 750s\nVulkan swapchain...", encoding="utf-8")
                (cand / "import.log").write_text("", encoding="utf-8")
                runner.XORG_LOG.write_text("(EE) no screens found", encoding="utf-8")
                arts = runner.failure_log_artifacts()
            finally:
                runner.WORK_DIR, runner.XORG_LOG = saved
        names = [a["filename"] for a in arts]
        self.assertIn("framegate-failure-out-candidate-godot.log", names)
        self.assertIn("framegate-failure-Xorg.99.log", names)
        self.assertTrue(all(a["kind"] == "logs" and a["mimeType"] == "text/plain" for a in arts))


class NvidiaLibsTest(unittest.TestCase):
    def test_only_missing_driver_libraries_are_copied(self):
        with tempfile.TemporaryDirectory() as tmp:
            extract, lib_dir = pathlib.Path(tmp) / "x", pathlib.Path(tmp) / "lib"
            extract.mkdir()
            lib_dir.mkdir()
            for name in ("libnvidia-tls.so.580.1", "libnvidia-glcore.so.580.1", "libnvidia-tls.so.570.0",
                         "libGLX_nvidia.so.580.1"):
                (extract / name).write_text("new", encoding="utf-8")
            (lib_dir / "libnvidia-glcore.so.580.1").write_text("host", encoding="utf-8")
            saved = runner.subprocess.run
            runner.subprocess.run = lambda *a, **k: None
            try:
                installed = runner._install_missing_nvidia_libs(extract, "580.1", lib_dir)
            finally:
                runner.subprocess.run = saved
            self.assertEqual(installed, ["libGLX_nvidia.so.580.1", "libnvidia-tls.so.580.1"])
            self.assertEqual((lib_dir / "libnvidia-glcore.so.580.1").read_text(encoding="utf-8"), "host")


class NvidiaVulkanTest(unittest.TestCase):
    def setUp(self):
        self.saved = (runner.nvidia_icd_manifest, runner._vulkan_devices)
        runner.nvidia_icd_manifest = lambda: "/etc/vulkan/icd.d/nvidia_icd.json"

    def tearDown(self):
        runner.nvidia_icd_manifest, runner._vulkan_devices = self.saved

    def test_loader_is_pinned_to_the_nvidia_icd(self):
        runner._vulkan_devices = lambda env: (["NVIDIA L4"], "")
        env = runner.require_nvidia_vulkan(":99")
        self.assertEqual(env["VK_DRIVER_FILES"], "/etc/vulkan/icd.d/nvidia_icd.json")
        self.assertEqual(env["VK_ICD_FILENAMES"], "/etc/vulkan/icd.d/nvidia_icd.json")

    def test_llvmpipe_only_fails_fast_with_loader_output(self):
        calls = []

        def fake(env):
            calls.append(env.get("VK_LOADER_DEBUG"))
            return ["llvmpipe (LLVM 20.1.2, 256 bits)"], "ERROR: libGLX_nvidia.so.0: cannot open shared object file"
        runner._vulkan_devices = fake
        with self.assertRaises(runner.RunnerError) as ctx:
            runner.require_nvidia_vulkan(":99")
        self.assertIn("llvmpipe", str(ctx.exception))
        self.assertIn("libGLX_nvidia", str(ctx.exception))
        self.assertEqual(calls, [None, "error,warn,driver"])


class DeadlineTest(unittest.TestCase):
    def tearDown(self):
        runner.os.environ.pop("FRAMEGATE_DEADLINE_EPOCH", None)

    def test_without_deadline_the_requested_timeout_is_kept(self):
        runner.os.environ.pop("FRAMEGATE_DEADLINE_EPOCH", None)
        self.assertEqual(runner.capped_timeout(750, "x"), 750)

    def test_timeout_is_capped_to_leave_room_for_the_report(self):
        runner.os.environ["FRAMEGATE_DEADLINE_EPOCH"] = str(runner.time.time() + 300)
        t = runner.capped_timeout(750, "x")
        self.assertTrue(250 <= t <= 300 - runner.REPORT_RESERVE_SEC, t)

    def test_no_time_left_fails_fast_with_a_reportable_error(self):
        runner.os.environ["FRAMEGATE_DEADLINE_EPOCH"] = str(runner.time.time() + 30)
        with self.assertRaises(runner.RunnerError):
            runner.capped_timeout(750, "Godot")


class GpuProbeTest(unittest.TestCase):
    def test_probe_reports_blocked_with_log(self):
        with tempfile.TemporaryDirectory() as tmp:
            old = runner.WORK_DIR
            runner.WORK_DIR = pathlib.Path(tmp)
            try:
                with self.assertRaises(runner.RunnerError) as ctx:
                    runner.run_gpu_probe()
                self.assertIn("Diagnostic GPU probe (no Xorg, no Godot)", str(ctx.exception))
                log = pathlib.Path(tmp) / "out" / "gpu-probe.log"
                self.assertIn("===== nvidia-smi", log.read_text())
                arts = runner.failure_log_artifacts()
                self.assertTrue(any("gpu-probe" in a.get("filename", "") for a in arts))
            finally:
                runner.WORK_DIR = old
