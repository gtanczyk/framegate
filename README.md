# FrameGate

A Jira quality gate for 3D rendering changes. FrameGate renders your branch and its baseline on a
short-lived Spot GPU in your own GCP project, diffs the frames pixel by pixel, measures frame rate
and VRAM, and blocks the issue (or the pull request) when the change breaks the budget.

Built for Atlassian Codegeist 2026 on Forge. [Devpost](https://devpost.com/software/framegate) ·
[Demo video](https://youtu.be/xAqy4FQaMt8)

| Comment-only shader refactor: **SHIP** | Water tint change: **BLOCKED** |
| --- | --- |
| ![SHIP run on an NVIDIA L4](docs/ship.jpg) | ![BLOCKED run, delta heatmap](docs/blocked.jpg) |
| 0.00% changed pixels, 335.6 FPS avg, 311.8 FPS 1% low | 18.78% changed pixels (limit 2%), 352.5 FPS avg |

Both screenshots are real runs on an NVIDIA L4 Spot VM. Each took 56 to 58 seconds from VM
start to verdict and cost about $0.004.

## How a run works

1. Someone writes what to check in the Jira issue panel, in plain English or Polish
   ("compare the water on demo/water-tint against main at 1080p").
2. A Claude Managed Agent turns the text into an execution plan. If the repo is on GitHub, it reads
   the repo first. There is no regex or heuristic fallback: without an Anthropic API key, nothing runs.
3. Forge starts a Spot VM in the customer's GCP project (L4 or T4, or a CPU-only tier for testing).
   The VM pulls the runner image from GHCR and checks out both refs.
4. The runner renders the same Godot 4.3 scene from the candidate and the baseline under Vulkan, with
   a fixed simulation step, and records frame times, peak VRAM (`nvidia-smi`) and engine errors.
5. It compares the captured frames (changed pixel %, block SSIM, heatmap) and sends signed results
   back to a Forge web trigger (HMAC).
6. FrameGate attaches baseline, candidate and diff images to the issue, evaluates the gate and
   deletes the VM and its disk.

## Gate

Thresholds come from, in order: built-in defaults, an SLA table on a linked Confluence page, and
`.framegate.yml` on the checked-out branch. A run fails the gate when any metric misses its
threshold, when a step errors, or when Godot ends up on a software Vulkan driver (`llvmpipe`).

```yaml
# .framegate.yml (every key optional)
version: 1
sla:
  minAvgFps: 60
  minOnePercentLowFps: 45
  maxVramGb: 6.0
  maxVisualDiffPct: 2.0
benchmark:
  project: gpu-runner/sample-project
  resolution: 1920x1080
  warmupFrames: 120
  frames: 600
  captureFrames: [270, 570]
  baselineRef: main
```

The full file with comments is [`.framegate.yml`](.framegate.yml).

## What it adds to Atlassian

| Where | Module | What it does |
| --- | --- | --- |
| Jira issue | `jira:issuePanel` | Write the intent, see the plan and cost estimate, inspect results (split wipe, heatmap, onion skin, frame-time chart), pin a defect as a sub-task |
| Jira workflow | `jira:workflowValidator` | Blocks the move to Done unless the latest run passed |
| Jira settings | `jira:adminPage` | GCP credentials, GPU tier, zones, VM TTL, budget caps, Anthropic key, live fleet with Force Terminate |
| Confluence | `macro` | Reads FPS / 1% low / VRAM / p99 budgets from a spec table and shows the linked issue's status |
| Rovo | `rovo:agent` x2, `rovo:mcp` | GPU Orchestrator starts runs from chat, Release Gatekeeper answers "can this ship?" |
| Bitbucket | `bitbucket:mergeCheck`, PR card | Blocks the merge when the linked issue's run failed (separate app in `bitbucket-app/`) |

## Cost and cleanup

A forgotten GPU VM is the expensive failure, so there are three independent kill paths:

- the VM is created with `maxRunDuration` and `instanceTerminationAction: DELETE`, so GCP deletes it at the TTL;
- a watchdog inside the VM shuts it down before that;
- FrameGate deletes the VM as soon as results arrive, and marks any run with no result after its TTL as failed.

The admin page also has a per-run cost ceiling, a monthly budget cap and per-project spend.

## What is real and what is not

- **Real:** planner, VM lifecycle, Godot render, frame timing, VRAM, pixel diff, heatmap, Jira
  attachments, gate. Verified end to end on an NVIDIA L4 on 2026-12-15/16.
- **Implemented, less tested:** `video-flythrough` (Godot Movie Maker + ffmpeg) and `cuda-compute`
  (runs a script from your repo that writes a JSON of metrics). The Bitbucket app was not tested on
  a live workspace.
- **Simulated:** the Evaluation Sandbox billing mode. It runs the real planner but returns canned
  results without a VM. Every view labels those runs as simulated. It exists so you can try the app
  without a GCP project.

## Repository layout

```
forge-app/       Forge app: resolvers, planner, GCP client, gate, Custom UI (static/issue-panel)
bitbucket-app/   Bitbucket Cloud merge check and PR card
gpu-runner/      runner.py, Godot harness, Dockerfile, sample Godot project
infra/           GCP setup script, Forge deploy helpers, planner agent setup
```

## Running it

Checks (same as CI):

```bash
cd forge-app && npm install && npm run build:ui && npm run typecheck && npm test
cd bitbucket-app && npm install && npm run build:ui && npm run typecheck && npm test
python3 -m unittest discover -s gpu-runner/tests
```

Runner on its own, no GPU needed (falls back to lavapipe and reports it):

```bash
docker build -t framegate-runner gpu-runner
docker run --rm -e RUN_ID=local -e FRAMEGATE_OUT_DIR=/out -v "$PWD/out:/out" framegate-runner
```

Your own install:

1. `./infra/setup-gcp.sh <gcp-project>` creates the service account (it needs
   `roles/compute.instanceAdmin.v1`).
2. `cd forge-app && forge register && forge deploy && forge install`.
3. In **Jira settings → Apps → FrameGate Compute & FinOps**, pick BYOC, paste the service account
   key and your Anthropic API key (stored with Forge Secret Storage), then use **Verify IAM & GPU
   Quota**. New GCP projects start with `GPUS_ALL_REGIONS = 0`; the CPU-only tier works without
   GPU quota and proves the pipeline, but the gate will block it as software rendering.

[Privacy policy](PRIVACY.md)
