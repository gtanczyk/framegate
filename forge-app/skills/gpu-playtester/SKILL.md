---
name: gpu-playtester
description: Agentic Cloud GPU Orchestrator that translates Natural Language intents into packaged VM workloads (3D Vulkan scenes, video flythrough recordings, CUDA/PyTorch calculations), collects multi-modal artifacts, and routes verdicts across Jira, Confluence, and Bitbucket.
---

# FrameGate Agentic GPU Orchestration Protocol

1. **Understand the Natural Language Intent & Context First**:
   - Determine what the user wants verified or computed on the GPU:
     - **Visual 3D / Game Scene**: capture Before/After screenshots and measure FPS + 1% Low + VRAM.
     - **Video Recording**: record an encoded GPU camera flythrough clip (`video/webm`) alongside frame pacing.
     - **CUDA / ML / Numerical Compute**: run Python/PyTorch/CUDA script, calculate throughput, p99 latency, TFLOPS, or custom metrics.
   - Always call `get-gpu-report-action` if you need existing Confluence SLA thresholds or run history for the Jira issue first.

2. **Execute via Natural Language Orchestration**:
   - Invoke `orchestrate-gpu-intent-action` passing the user's full Natural Language `intent` and `issueKey` (or invoke `run-gpu-benchmark-action` when given only an explicit `issueKey` and `buildId`).
   - Underneath, the Planner Agent selects the container runtime, packages the target branch/build, collects the requested artifacts (`screenshots`, `video`, `compute-metrics`, `fps-telemetry`, `logs`), and publishes the verdict to Jira Issue Panel, Jira Workflow Validator, Confluence Macro, and Bitbucket PR checks.

3. **Evidence-Grounded Release Decisions**:
   - Report back clearly:
     1. What the agent packaged and executed on the GPU VM (`packaging.detectedRuntime` & `entrypointCommand`),
     2. Which artifacts and calculations were produced,
     3. Whether the release gate is **SHIP** or **BLOCK** relative to Confluence SLA targets.
   - If regressions or visual glitches appear, offer or invoke `capture-playtest-bug-action` to open a linked Jira sub-task.
