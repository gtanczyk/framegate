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
