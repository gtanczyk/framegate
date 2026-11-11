# FrameGate — Agentic Cloud GPU Orchestrator & Verifier across Jira, Confluence, Bitbucket & Rovo

> **Codegeist 2026: Build with context. Ship with confidence.**  
> Express **Natural Language Intents** in **Jira**, **Bitbucket Pull Requests**, **Confluence**, **Rovo Agents**, or **Atlassian MCP** — and let **FrameGate's multi-agent pipeline** automatically decide what container/runtime to package, spin up an ephemeral **Google Cloud GPU (`NVIDIA L4 / T4`)**, generate screenshots, camera flythrough videos, FPS/VRAM telemetry, or CUDA compute metrics, and route verdicts directly back into Atlassian workflow gates and merge checks.

---

## Why FrameGate?

Engineering, 3D/game, rendering, and ML teams plan and review work in **Jira**, **Confluence**, and **Bitbucket**, yet verifying GPU-bound workloads still requires manual local rigs, custom scripts, or idle cloud VMs:

1. **Natural Language Intent -> Autonomous GPU Plan:** Instead of hardcoding bash runners, users write an intent in plain English or Polish (e.g., *"Record a 6s camera flythrough video of Harbor_Night_Rain on build #142 and verify FPS against Confluence SLA"*, or *"Benchmark PyTorch CUDA batch=32 fp16 throughput and p99 latency"*).
2. **Multi-Agent Architecture (Planner -> Executor -> Gatekeeper):**
   - **Intent Planner Agent (`Vertex AI Gemini 2.5 Flash` + deterministic offline planner):** Inspects Jira issue context, linked Confluence SLA budgets, and PR metadata to synthesize a structured `GpuExecutionPlan` (container runtime, packaging command, execution command, expected artifacts, numerical metrics, and target Atlassian surfaces).
   - **On-VM Executor Agent (`gpu-runner/runner.py`):** Decodes `PLAN_JSON_B64` on a Spot GCP GPU VM (`Godot 4 Vulkan`, `Xvfb + FFmpeg NVENC`, or `PyTorch CUDA`), captures `nvidia-smi` telemetry + visual/video/compute artifacts, posts HMAC-signed results to a Forge Webtrigger, and self-terminates (*Zombie Killer*).
   - **Gatekeeper Agent (`rovo:agent` + native gates):** Evaluates outputs against Confluence SLAs and enforces **Jira Workflow Validators** and **Bitbucket PR Merge Checks**.
3. **Dual-Mode for Judges & Studios:**
   - **Demo Sandbox Mode (Zero-Config Default):** Works immediately upon installation—test NL intents, inspect synthesized execution plans, compare Before/After shader frames, preview camera flythrough clips and CUDA metrics, and test workflow/merge gates with zero cloud setup.
   - **Live BYO-GCP GPU + Gemini Mode:** Paste one GCP Service Account JSON into **Jira Settings -> Apps -> FrameGate GPU Configuration** (stored encrypted in `@forge/kvs` Secret Store) to unlock live **Vertex AI Gemini** planning and **Compute Engine L4/T4 Spot GPU** execution.

---

## 7 Atlassian Surfaces Included

| Product | Module | Purpose |
| :--- | :--- | :--- |
| **Jira** | `jira:issuePanel` | Interactive **NL Intent Composer**, live Agent Execution Plan preview, Before/After visual diff, video & CUDA compute tabs, 1-click bug sub-task creator |
| **Jira** | `jira:workflowValidator` | Blocks transitioning issues to **Done** when the latest GPU verification failed or breached Confluence SLA |
| **Jira** | `jira:adminPage` | Encrypted GCP Service Account setup (`@forge/kvs` secrets), GPU machine type selector, and Bitbucket HMAC Bridge credentials |
| **Confluence** | `macro` | Live embedded **GPU SLA & Artifact Gate** inside spec pages—parses FPS/VRAM targets from the page and displays live pass/fail status |
| **Bitbucket Cloud** | `bitbucket:mergeCheck` | Blocks Pull Request merges when GPU verification for the linked Jira issue (`PROJ-123`) fails or regresses |
| **Bitbucket Cloud** | `bitbucket:repoPullRequestCard` | Displays GPU metrics, artifacts, and an inline **NL Intent Runner** directly on the Bitbucket PR view |
| **Rovo & MCP** | `rovo:agent` (x2), `rovo:skill`, `rovo:mcp` | `@FrameGate GPU Orchestrator` & `@FrameGate Release Gatekeeper` agents + reusable skill + MCP tools (`orchestrate_gpu_intent`, `run_gpu_benchmark`, `get_gpu_run_report`, `capture_playtest_bug`) |

---

## Repository Structure

```text
codegeist2026/
├── forge-app/                  # Jira + Confluence + Rovo + MCP Forge app (nodejs22.x, Custom UI React)
│   ├── manifest.yml            # Issue Panel, Workflow Validator, Admin Page, Confluence Macro, Webtrigger, Rovo & MCP
│   ├── src/
│   │   ├── agent/              # Agentic NL Intent Planner (Vertex AI Gemini + multi-lingual heuristic fallback)
│   │   ├── confluence/         # Confluence SLA budget parser & macro context resolver
│   │   ├── gcp/                # Google Compute Engine OAuth2 JWT Spot GPU dispatcher (PLAN_JSON_B64)
│   │   ├── jira/               # Issue context extractor, sub-task creator & Workflow Validator gate
│   │   ├── sandbox/            # Multi-modal Demo Sandbox synthesizer (screenshots, video, CUDA compute, FPS)
│   │   └── webtrigger/         # HMAC-SHA256 callback & Bitbucket cross-product bridge
│   ├── skills/gpu-playtester/  # Reusable rovo:skill package (SKILL.md)
│   └── static/issue-panel/     # Vite + React Custom UI (Issue Panel, Confluence Macro & Admin views)
├── bitbucket-app/              # Companion Bitbucket Cloud Forge app (Merge Check + PR Card + Workspace Config)
│   ├── manifest.yml            # bitbucket:mergeCheck, bitbucket:repoPullRequestCard, workspaceSettingsMenuPage
│   ├── src/                    # Jira key extractor, HMAC Webtrigger client & PR merge gate evaluator
│   ├── static/pr-card/         # Custom UI PR card with inline NL Intent dispatch
│   └── bitbucket-pipelines.example.yml
├── gpu-runner/                 # Dockerized On-VM Executor Agent for GCP Spot GPUs
│   ├── Dockerfile              # NVIDIA CUDA/Vulkan runtime + Godot 4 headless + FFmpeg + Python runner
│   └── runner.py               # Decodes PLAN_JSON_B64, runs 3D/video/CUDA plan, samples nvidia-smi & posts HMAC callback
├── infra/
│   ├── setup-gcp.sh            # gcloud setup script for Service Account, Artifact Registry & GPU quota check
│   └── deploy-local.sh         # Optional non-interactive Forge deploy helper
└── .github/workflows/          # Automated CI (tests + UI builds) & non-interactive Forge deployment workflows
```

---

## Quickstart

### 1. Build & Run Tests Locally
```bash
# Jira + Confluence + Rovo app
cd forge-app && npm install && npm run build:ui && npm test

# Bitbucket Cloud companion app
cd ../bitbucket-app && npm install && npm run build:ui && npm test
```

### 2. Automated Cloud Deployment via GitHub Actions
Configure repository secrets in GitHub (`Settings -> Secrets and variables -> Actions`):
- `FORGE_EMAIL` — your Atlassian account email
- `FORGE_API_TOKEN` — an Atlassian API token

Run **Forge Deploy & Provision** from the **Actions** tab to automatically validate manifests, register App IDs, and deploy/install `forge-app` (Jira + Confluence + Rovo) and optionally `bitbucket-app` (Bitbucket Cloud).

### 3. Enable Live GCP GPU + Vertex AI Gemini Mode (Optional)
```bash
./infra/setup-gcp.sh <YOUR_GCP_PROJECT_ID> europe-west4
```
Paste the Service Account JSON into **Jira Settings -> Apps -> FrameGate GPU Configuration** to switch from Demo Sandbox Mode to Live GCP GPU + Gemini Mode.
