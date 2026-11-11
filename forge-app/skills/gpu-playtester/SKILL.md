---
name: gpu-playtester
description: Verify 3D game builds on Google Cloud GPUs against Jira issue context and Confluence FPS/VRAM performance budgets.
---

# FrameGate GPU Playtester Procedure

Use this skill whenever a developer, QA tester, or producer asks whether a game build or Jira issue is ready to ship, wants to run a Cloud GPU smoke/FPS test, or wants to file a GPU playtest regression sub-task.

## Step-by-Step Workflow

1. **Inspect Context First (`get-gpu-report-action`)**:
   - Retrieve the target Jira issue's scene/map context, linked Confluence Performance Budget thresholds (`minAvgFps`, `minOnePercentLowFps`, `maxVramGb`), sprint GPU spend, and latest benchmark telemetry.
2. **Trigger Verification When Needed (`run-gpu-benchmark-action`)**:
   - If no benchmark exists for the requested build (for example `build-141` vs `build-142`) or the user asks to re-test on GPU, invoke `run-gpu-benchmark-action` with `issueKey` and `buildId`.
3. **Deliver an Evidence-Backed Verdict**:
   - Present a concise comparison table showing measured `Average FPS`, `1% Low FPS`, `Peak VRAM (GB)`, and `Vulkan Shader Errors` alongside the Confluence SLA thresholds.
   - Clearly state either **SHIP WITH CONFIDENCE** or **BLOCK RELEASE** and explain every violated threshold.
4. **Log Regressions (`capture-playtest-bug-action`)**:
   - When a build violates SLA or exhibits shader glitches and the user asks to log or track the bug, invoke `capture-playtest-bug-action` to create a structured Jira sub-task with GPU coordinates and measured FPS.
