# FrameGate — Cloud GPU Game Verifier & Playtest Rig for Jira

> **Codegeist 2026: Build with context. Ship with confidence.**  
> Connect **Jira** issue context and **Confluence** performance budgets (FPS / 1% Low / VRAM SLA) with on-demand **Google Cloud GPU (NVIDIA L4 / T4)** 3D game verification, visual shader regression checks, **Rovo Agents**, and **Atlassian MCP** tools.

---

## Why FrameGate?

Game studios and 3D engineering teams live in **Jira** and **Confluence**, yet verifying a graphics bug or frame-rate regression still requires downloading a 40 GB build onto a local desktop with a dedicated GPU:

1. **Producers, designers, and QA on lightweight laptops** cannot verify shader fixes or GPU performance tickets directly from Jira.
2. **Performance budgets live in Confluence** (`≥ 60 FPS @ 1080p`, `1% low ≥ 45 FPS`, `VRAM ≤ 6 GB`), disconnected from actual build verification in Jira.
3. **Cloud GPU VMs left idle** over a weekend silently burn sprint budgets.

**FrameGate** bridges Atlassian's organizational context with ephemeral GCP GPU execution:
- **Context-Aware Benchmarks:** Automatically extracts target map/scenario parameters from the Jira issue and SLA thresholds from linked Confluence pages.
- **Asynchronous GCP GPU Dispatch (`< 25s` Forge invocation safe):** Triggers ephemeral Spot `g2-standard-4` (`NVIDIA L4`) or `T4` instances via Google Compute Engine REST API and receives results asynchronously via HMAC-authenticated **Forge Webtriggers** before auto-terminating the VM (*Zombie Killer*).
- **Dual-Mode for Judges & Studios:**
  - **Demo Sandbox Mode (Zero-Config Default):** Works immediately upon installing from the Forge installation link—compare `Build #141 (Broken Water Shader & 28 FPS Drop)` vs. `Build #142 (Fixed Vulkan Fog & 78 FPS)`, inspect Before/After frames, and capture bugs as Jira sub-tasks.
  - **Live BYO-GCP GPU Mode:** Configure a GCP Service Account securely in Forge Encrypted Secret Store (`@forge/kvs`) via the Jira Admin page to run containerized **Godot 4 + Vulkan + `nvidia-smi`** workloads on real NVIDIA GPUs.
- **Rovo Agent & Atlassian MCP Ready:** Includes `@FrameGate-Playtester` (`rovo:agent` + `rovo:skill`) and `rovo:mcp` tools (`run_gpu_benchmark`, `get_gpu_run_report`, `capture_playtest_bug`) for Rovo Studio and external AI coding assistants.

---

## Repository Structure

```text
codegeist2026/
├── forge-app/                  # Atlassian Forge app (nodejs22.x, @forge/kvs, Custom UI React)
│   ├── manifest.yml            # Jira Issue Panel, Admin Page, Webtrigger, Rovo Agent, Skill & MCP
│   ├── src/                    # Backend resolvers, GCP Compute Engine JWT client, Confluence SLA parser
│   ├── skills/gpu-playtester/  # Reusable rovo:skill package (SKILL.md)
│   └── static/issue-panel/     # Vite + React Custom UI (Issue Panel & Admin Config views)
├── gpu-runner/                 # Dockerized Vulkan headless 3D benchmark & telemetry agent for GCP GPU
│   ├── Dockerfile              # NVIDIA CUDA/Vulkan runtime + Godot 4 headless + Python runner
│   └── runner.py               # Executes scene, samples nvidia-smi & frame times, posts to Forge Webtrigger
├── infra/
│   └── setup-gcp.sh            # gcloud setup script for Service Account, Artifact Registry & GPU quota check
└── .github/workflows/          # Automated CI tests & non-interactive Forge deployment workflows
```

---

## Quickstart

### 1. Build & Test Locally
```bash
cd forge-app
npm install
npm run build:ui
npm test
```

### 2. Automated Deployment via GitHub Actions
Add two repository secrets in GitHub (`Settings -> Secrets and variables -> Actions`):
- `FORGE_EMAIL` — your Atlassian account email
- `FORGE_API_TOKEN` — an API token from https://id.atlassian.com/manage-profile/security/api-tokens

Then run the **Forge Deploy & Provision** workflow from the **Actions** tab to:
1. Register the Forge app ID (first run),
2. Deploy & install to `tanczyk-26.atlassian.net` (or provision a 90-day Rovo-enabled demo site via `forge site provision`).

### 3. Provision GCP GPU Runner (Optional — Live GPU Mode)
```bash
./infra/setup-gcp.sh <YOUR_GCP_PROJECT_ID> europe-west4
```
Paste the generated Service Account JSON into **Jira Settings -> Apps -> FrameGate GPU Configuration** to switch from Demo Sandbox Mode to Live GCP GPU Mode.
