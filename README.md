# FrameGate

**A GPU quality gate for game builds, right inside Jira.**

You describe what to check, in plain English or Polish, on a Jira issue. FrameGate starts a
throwaway VM in your own Google Cloud project, renders the branch, measures it, compares every
pixel with the baseline, and stops the issue from moving to Done when quality falls below the
SLA.

Built solo for Atlassian Codegeist 2026. [Watch the 60-second demo](https://youtu.be/FXtljTre0CQ).

```text
"Check that the new water shader keeps 60 FPS at 1080p and doesn't change the lighting"
        │
        ▼
Claude Managed Agent ──► plan ──► Spot VM in your GCP ──► Godot render + benchmark + pixel diff
                                                                  │
Jira issue panel ◄── verdict, screenshots, heatmap, video ◄───────┘
Workflow validator: Done is blocked if the SLA fails
```

---

## What it does

- **Checks in plain language.** A Claude Managed Agent reads the issue and, when the repository
  is on GitHub, looks through it before turning the request into a run plan. There is no form
  to fill in.
- **Real measurements.** The runner checks out the branch, renders the Godot 4.3 scene under
  Vulkan, and reports average FPS, 1% low, GPU and CPU frame times, and peak VRAM. No number
  in the result is hardcoded, and a failed step fails the gate.
- **Pixel diff against the baseline.** The baseline ref is rendered on the same machine with a
  fixed simulation step. You get the share of changed pixels, block SSIM, and a heatmap, all
  attached to the Jira issue.
- **A gate, not a dashboard.** A Jira workflow validator stops the transition to Done when a
  run is missing or fails its thresholds.
- **Your cloud, your bill.** VMs run in your own GCP project. Each one has a hard TTL, deletes
  itself when the TTL runs out, and is deleted as soon as the runner reports back.

## Where it shows up

| Where | What you get |
| --- | --- |
| Jira issue panel | Write the check, see the cost estimate, then the verdict, a before/after loupe, the heatmap and a flythrough video |
| Jira workflow | The *FrameGate GPU Quality Gate* validator on the transition to Done |
| Jira admin page | Cloud setup, IAM and GPU quota check, spend per project, TTL limits, fleet kill switch |
| Confluence | The *FrameGate GPU SLA* macro: reads FPS, 1% low, p99 and VRAM targets from a spec table and shows live status |
| Rovo | *GPU Orchestrator* and *Release Gatekeeper* agents that start runs and explain verdicts, using the same Forge functions as the panel |
| Bitbucket Cloud | A merge check and a PR card (companion app in `bitbucket-app/`) |

## Configure a repository

Add a `.framegate.yml` to the repository. Every key is optional. Without the file, FrameGate
looks for a `project.godot` on the branch and uses the default thresholds.

```yaml
version: 1
sla:
  minAvgFps: 60
  minOnePercentLowFps: 45
  maxVramGb: 6.0
  maxVisualDiffPct: 2.0
benchmark:
  scene: res://main.tscn
  resolution: 1920x1080
  frames: 600
  captureFrames: [270, 570]
  baselineRef: main
```

See [`.framegate.yml`](.framegate.yml) for the full annotated example.

## Try it

**In Jira**, open **Jira Settings → Apps → FrameGate Compute & FinOps**:

1. Add your own `ANTHROPIC_API_KEY` for the planner. Forge Secret Storage keeps it encrypted,
   per installation.
2. Pick a billing mode:
   - **Evaluation Sandbox** needs no credentials and returns simulated numbers. Every view
     labels these runs as simulated.
   - **BYOC · Customer Cloud** runs for real in your GCP project. `infra/setup-gcp.sh` creates
     the service account, which needs only `roles/compute.instanceAdmin.v1`.
3. No GPU quota yet? New GCP projects start with `GPUS_ALL_REGIONS = 0`. Set the hardware tier
   to **CPU only · software Vulkan** with a TTL of at least 10 minutes. The whole pipeline then
   runs on an `e2-standard-4` Spot VM. FrameGate detects software rendering and fails the gate
   on purpose, so this tier proves the pipeline works, not GPU performance.

**On your machine**, run the runner with no cloud and write the results to `./out`:

```bash
docker build -t framegate-runner gpu-runner
docker run --rm -e RUN_ID=local -e FRAMEGATE_OUT_DIR=/out -v "$PWD/out:/out" framegate-runner
```

## Status

| | |
| --- | --- |
| ✅ Verified end to end on GCP (2026-11-14) | Jira issue → Claude planner → Spot VM → Godot Vulkan render (CPU tier) → signed callback → verdict and attachments in Jira → VM and disk deleted. About 3 minutes and $0.002. |
| ⏳ Not verified yet | A run on a real NVIDIA L4 or T4 Spot VM, which is waiting for GPU quota. |
| 🧪 Simulated | Evaluation Sandbox runs only. |
| 🔜 Next | Bitbucket merge checks driven by live verdicts. |

## Repository layout

```text
forge-app/       Jira, Confluence and Rovo app (Forge, TypeScript, Custom UI)
  src/agent/     Claude Managed Agent planner
  src/gate/      SLA evaluation and the workflow validator
  src/gcp/       Spot VM lifecycle, TTL and cleanup
bitbucket-app/   Bitbucket Cloud merge check and PR card
gpu-runner/      Docker image that renders, benchmarks and diffs (Python + Godot harness)
infra/           GCP setup and Forge deploy scripts
```

## Development

```bash
cd forge-app && npm install && npm run build:ui && npm run typecheck && npm test
cd ../bitbucket-app && npm install && npm run build:ui && npm run typecheck && npm test
```

CI runs the same steps on every push.
