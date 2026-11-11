# FrameGate — Universal Agentic Cloud GPU Verification & Evidence Runner

> **Atlassian Codegeist 2026: Build with context. Ship with confidence.**  
> Express **Natural Language Intents** (in English or Polish) across **Jira**, **Confluence**, **Bitbucket Pull Requests**, **Rovo Agents**, and **Atlassian MCP** — and let **FrameGate** package your branch onto an ephemeral **Spot GPU (`NVIDIA L4 / T4`)**, generate **pixel-aligned 3D render diffs**, **headless simulation walkthrough videos**, or **CUDA / vLLM latency & throughput benchmarks**, enforce **FinOps & Zero-Zombie TTL guardrails**, and gate **Jira Workflow Transitions** and **Bitbucket PR Merges**.

---

## Key Capabilities

### 1. Polymorphic Evidence Views Driven by Natural Language Intent
Instead of forcing every workload into a single dashboard, FrameGate synthesizes a structured `GpuExecutionPlan` and adapts its Jira, Confluence, and Bitbucket UI to the workload automatically:
- **`3d-scene-benchmark` (Visual Render Diff):** Pixel-aligned Before/After split loupe, SSIM structural divergence (`%`), frame-rate stability (`Avg FPS` & `1% Low`), peak VRAM, and real binary PNG diff attachments uploaded directly to the Jira issue.
- **`video-flythrough` (Headless Simulation Walkthrough):** 1080p60 NVENC simulation capture (`AMR / LiDAR / Isaac / Vulkan`), interactive timeline scrubber (`0.0s–8.0s`), annotated frame-time spike pins (`29.8 ms`), and 1-click timestamped Jira defect sub-task creation.
- **`cuda-compute` (CUDA / PyTorch / vLLM Benchmark):** Dedicated ML & compute view (zero game metrics) displaying token throughput (`tok/s`), `p50 / p90 / p95 / p99` decode latency bars against Confluence SLA ceilings, sustained Tensor Core `TFLOPS`, peak allocated VRAM, and `nvidia-smi` stdout logs.

### 2. Enterprise Setup, BYOC Billing & Zero-Zombie FinOps (`jira:adminPage`)
- **Three Billing Models:**
  - **BYOC · Customer Cloud (`0%` FrameGate markup):** Spawns ephemeral Spot L4/T4 VMs directly in the customer's GCP project (`~$0.24/hr` Spot). Source code and rendered assets never leave the customer's VPC and GCS lifecycle bucket.
  - **Evaluation Sandbox (`$0.00`):** Instant zero-credential polymorphic runs for Day-0 onboarding and hackathon evaluation.
  - **Managed GPU Credits:** Optional workspace-governed prepaid Spot GPU pool.
- **Zero-Zombie Hardware Safety:** Every Spot VM is launched with GCP Compute Engine hypervisor `scheduling.maxRunDuration` + `instanceTerminationAction: DELETE` + an internal shell TTL watchdog, guaranteeing automatic VM and scratch NVMe deletion even on container hangs.
- **FinOps Cost Caps & Kill-Switch:** Workspace cycle budget progress bar, hard cap blocker (`100%`), per-run cost ceiling (`$0.35`), spend breakdown by **Jira Project**, pre-flight cost estimate pill (`est. ~$0.011`), and a live fleet table with **`Force Terminate`**.

### 3. Secure Developer Repo Setup (`.framegate.yml` + Zero-Config Auto-Discovery)
- **Declarative `.framegate.yml` Allowlist:** Maps free-form NL intents onto repository-approved container images and whitelisted CLI flags (`allowFlags`), preventing arbitrary shell injection from untrusted issue/PR text.
- **Zero-Config Auto-Discovery:** Automatically detects `Dockerfile.gpu`, `bench_*.py`, or `project.godot` on the linked Jira Development branch / Bitbucket PR when `.framegate.yml` is absent.

---

## 7 Atlassian Surfaces Included

| Product | Module | Purpose |
| :--- | :--- | :--- |
| **Jira** | `jira:issuePanel` | Clean Empty State + **NL Intent Composer**, pre-flight Spot cost pill, `.framegate.yml` & Execution Plan drawers, 3 polymorphic evidence views, binary Jira attachments, 1-click sub-task creator |
| **Jira** | `jira:workflowValidator` | `FrameGate GPU Quality Gate` — blocks transitioning issues to **Done** when unverified or when SLA / p99 / FPS thresholds fail |
| **Jira** | `jira:adminPage` | `FrameGate Compute & FinOps` — BYOC / Sandbox / Managed billing selector, IAM & GPU quota verifier, per-project spend table, TTL guardrails & fleet kill-switch |
| **Confluence** | `macro` | `FrameGate GPU SLA` — parses `FPS`, `1% Low`, `p99 ms`, and `VRAM GB` directly from engineering spec tables and displays live Jira verification status |
| **Bitbucket Cloud** | `bitbucket:mergeCheck` | Blocks Pull Request merges when GPU verification for the linked Jira issue (`ENG-142`) fails Confluence SLA |
| **Bitbucket Cloud** | `bitbucket:repoPullRequestCard` | Inline polymorphic GPU telemetry card & NL Intent runner directly on Bitbucket Pull Requests |
| **Rovo & MCP** | `rovo:agent` (x2), `rovo:skill`, `rovo:mcp` | `FrameGate GPU Orchestrator` & `FrameGate Release Gatekeeper` + MCP tools (`orchestrate-gpu-intent-action`, `run-gpu-benchmark-action`, `get-gpu-report-action`, `capture-playtest-bug-action`) |

---

## Quickstart

```bash
# Jira + Confluence + Rovo + MCP Forge app
cd forge-app && npm install && npm run build:ui && npm run typecheck && npm test

# Bitbucket Cloud companion app
cd ../bitbucket-app && npm install && npm run build:ui && npm run typecheck && npm test
```
