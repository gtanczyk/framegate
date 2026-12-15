#!/usr/bin/env python3
"""
FrameGate On-VM GPU Executor Agent.

Runs inside the runner container on an ephemeral GPU VM (docker --gpus all). Everything it
reports is measured on the machine it runs on:

  * 3d-scene-benchmark / video-flythrough: checks out the candidate ref (and the baseline ref)
    of the project repository, runs the Godot scene through the FrameGate harness on Vulkan,
    records per-frame wall-clock / GPU times, captures screenshots at fixed simulation frames,
    computes a pixel diff + SSIM against the baseline render and (optionally) records a clip
    with Godot Movie Maker + ffmpeg.
  * cuda-compute: runs the workload script from the repository and forwards the JSON it emits.

There are no canned numbers here. If a step cannot be executed, the callback carries an
`error` and the gate blocks; nothing is substituted.

Results are posted to the Forge webtrigger as HMAC-SHA256 signed JSON. Set FRAMEGATE_OUT_DIR to
also (or only) write payload.json and all artifacts to disk for local runs.
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import io
import json
import os
import pathlib
import re
import shutil
import statistics
import subprocess
import sys
import threading
import time
import traceback
import urllib.request

HERE = pathlib.Path(__file__).resolve().parent
HARNESS_SRC = HERE / "harness" / "framegate_harness.gd"
SAMPLE_PROJECT = HERE / "sample-project"
WORK_DIR = pathlib.Path(os.environ.get("FRAMEGATE_WORK_DIR", "/tmp/framegate-work"))
GODOT_BIN = os.environ.get("GODOT_BIN", "godot4")
POLICY_FILE = ".framegate.yml"

# Forge web trigger invocations accept at most 5 MB; stay well below after base64 + JSON.
MAX_INLINE_ARTIFACT_BYTES = int(os.environ.get("FRAMEGATE_MAX_INLINE_BYTES", str(3_200_000)))

DEFAULT_BENCH = {
    "scene": "",
    "resolution": "1920x1080",
    "warmupFrames": 120,
    "frames": 600,
    "captureFrames": [],
    "baselineRef": "main",
    "videoSeconds": 6,
    "pixelThreshold": 12,
}

SOFTWARE_ADAPTER_RE = re.compile(r"llvmpipe|lavapipe|swiftshader|software", re.I)
SHADER_ERROR_RE = re.compile(r"SHADER ERROR|Shader compilation failed|VK_ERROR_|Vulkan validation", re.I)
ENGINE_ERROR_RE = re.compile(r"^(ERROR|SCRIPT ERROR|SHADER ERROR):", re.M)
# Noise that is expected in a container without a sound card.
BENIGN_ERROR_RE = re.compile(r"audio_driver|alsa|pulse", re.I)


class RunnerError(Exception):
    """A step of the plan could not be executed. Reported verbatim to Forge."""


class Console:
    """Collects the lines shown in the Jira panel console and mirrors them to stdout."""

    def __init__(self) -> None:
        self.lines: list[str] = []

    def log(self, line: str) -> None:
        print(f"[FrameGate] {line}", flush=True)
        self.lines.append(line[:400])


CONSOLE = Console()


# --------------------------------------------------------------------------- plan / policy


def decode_execution_plan() -> dict:
    raw_b64 = os.environ.get("PLAN_JSON_B64", "").strip()
    if not raw_b64:
        return {}
    try:
        return json.loads(base64.b64decode(raw_b64).decode("utf-8"))
    except Exception as exc:  # noqa: BLE001
        CONSOLE.log(f"Could not decode PLAN_JSON_B64 ({exc}); continuing with defaults.")
        return {}


def load_repo_policy(repo_root: pathlib.Path) -> dict:
    """Parses .framegate.yml from the checked-out candidate. Returns {} when absent."""
    path = repo_root / POLICY_FILE
    if not path.is_file():
        return {}
    try:
        import yaml  # python3-yaml in the runner image

        data = yaml.safe_load(path.read_text(encoding="utf-8")) or {}
    except Exception as exc:  # noqa: BLE001
        raise RunnerError(f"{POLICY_FILE} is not valid YAML: {exc}") from exc
    if not isinstance(data, dict):
        raise RunnerError(f"{POLICY_FILE} must be a YAML mapping at the top level.")
    return data


def _num(value, lo: float, hi: float):
    try:
        n = float(value)
    except (TypeError, ValueError):
        return None
    if n != n or n < lo or n > hi:
        return None
    return n


def extract_sla_overrides(policy: dict) -> dict:
    """Validated `sla:` thresholds from .framegate.yml, forwarded to the Forge gate."""
    sla = policy.get("sla")
    if not isinstance(sla, dict):
        return {}
    limits = {
        "minAvgFps": (1, 1000),
        "minOnePercentLowFps": (1, 1000),
        "maxVramGb": (0.1, 512),
        "maxVisualDiffPct": (0, 100),
        "maxP99LatencyMs": (0.01, 600000),
    }
    out = {}
    for key, (lo, hi) in limits.items():
        if key in sla:
            n = _num(sla[key], lo, hi)
            if n is None:
                raise RunnerError(f"{POLICY_FILE}: sla.{key} must be a number in [{lo}, {hi}].")
            out[key] = n
    return out


def resolve_bench_params(plan: dict, policy: dict) -> dict:
    """Precedence: explicit values in the intent plan > .framegate.yml > defaults."""
    params = dict(DEFAULT_BENCH)
    yml = policy.get("benchmark") if isinstance(policy.get("benchmark"), dict) else {}
    planned = plan.get("benchmark") if isinstance(plan.get("benchmark"), dict) else {}
    for source in (yml, planned):
        for key in DEFAULT_BENCH:
            if source.get(key) not in (None, "", []):
                params[key] = source[key]
    if yml.get("project"):
        params["project"] = str(yml["project"])

    if not re.fullmatch(r"\d{3,5}x\d{3,5}", str(params["resolution"])):
        raise RunnerError(f"Invalid benchmark resolution '{params['resolution']}' (expected WxH).")
    params["warmupFrames"] = int(_num(params["warmupFrames"], 0, 5000) or DEFAULT_BENCH["warmupFrames"])
    params["frames"] = int(_num(params["frames"], 10, 20000) or DEFAULT_BENCH["frames"])
    params["videoSeconds"] = int(_num(params["videoSeconds"], 1, 30) or DEFAULT_BENCH["videoSeconds"])
    params["pixelThreshold"] = int(_num(params["pixelThreshold"], 0, 255) or DEFAULT_BENCH["pixelThreshold"])
    captures = params["captureFrames"]
    if not isinstance(captures, list) or not captures:
        w, n = params["warmupFrames"], params["frames"]
        captures = [w + n // 4, w + (3 * n) // 4]
    last = params["warmupFrames"] + params["frames"]
    params["captureFrames"] = sorted({min(max(0, int(c)), last) for c in captures})[:4]
    return params


# --------------------------------------------------------------------------- source checkout


def _git(args: list, cwd: pathlib.Path | None = None, timeout: int = 300) -> subprocess.CompletedProcess:
    return subprocess.run(["git", *args], cwd=cwd, capture_output=True, text=True, timeout=timeout)


def _authenticated_url(url: str) -> str:
    token = os.environ.get("PROJECT_REPO_TOKEN", "").strip()
    if token and url.startswith("https://") and "@" not in url.split("/")[2]:
        user = os.environ.get("PROJECT_REPO_USER", "x-token-auth").strip() or "x-token-auth"
        return url.replace("https://", f"https://{user}:{token}@", 1)
    return url


def checkout_ref(repo_url: str, ref: str, dest: pathlib.Path) -> str:
    """Shallow-fetches one ref into `dest`. Returns the resolved commit SHA."""
    if dest.exists():
        shutil.rmtree(dest)
    dest.mkdir(parents=True)
    _git(["init", "-q"], cwd=dest)
    _git(["remote", "add", "origin", _authenticated_url(repo_url)], cwd=dest)
    target = ref if ref and ref.lower() not in ("candidate/head", "head") else "HEAD"
    fetch = _git(["fetch", "-q", "--depth", "1", "origin", target], cwd=dest)
    if fetch.returncode != 0:
        detail = (fetch.stderr or fetch.stdout).strip().splitlines()[-1:] or ["unknown git error"]
        raise RunnerError(f"Cannot fetch ref '{ref}' from {repo_url}: {detail[0][:200]}")
    _git(["checkout", "-q", "FETCH_HEAD"], cwd=dest)
    sha = _git(["rev-parse", "HEAD"], cwd=dest).stdout.strip()
    CONSOLE.log(f"$ git fetch --depth 1 origin {target}  ->  {sha[:12]}")
    return sha


def find_godot_project(root: pathlib.Path, hint: str = "") -> pathlib.Path:
    if hint:
        candidate = (root / hint).resolve()
        if root.resolve() not in candidate.parents and candidate != root.resolve():
            raise RunnerError(f"benchmark.project '{hint}' escapes the repository.")
        if (candidate / "project.godot").is_file():
            return candidate
        raise RunnerError(f"No project.godot in '{hint}' (from {POLICY_FILE} benchmark.project).")
    found = sorted(
        (p.parent for p in root.rglob("project.godot") if ".git" not in p.parts),
        key=lambda p: (len(p.parts), str(p)),
    )
    if not found:
        raise RunnerError("Repository contains no Godot project (project.godot not found).")
    return found[0]


# --------------------------------------------------------------------------- GPU telemetry


def query_nvidia_smi() -> dict | None:
    """Returns live GPU telemetry, or None when no NVIDIA GPU is visible."""
    try:
        out = subprocess.check_output(
            [
                "nvidia-smi",
                "--query-gpu=name,memory.used,memory.total,utilization.gpu,temperature.gpu,driver_version",
                "--format=csv,noheader,nounits",
            ],
            text=True,
            timeout=5,
            stderr=subprocess.DEVNULL,
        ).strip()
        parts = [p.strip() for p in out.splitlines()[0].split(",")]
        return {
            "gpu_name": parts[0],
            "vram_mb": float(parts[1]),
            "vram_total_mb": float(parts[2]),
            "gpu_util_pct": float(parts[3]),
            "temp_c": float(parts[4]),
            "driver": parts[5],
        }
    except Exception:  # noqa: BLE001
        return None


class GpuSampler(threading.Thread):
    """Samples nvidia-smi while a workload runs to obtain real peak VRAM / utilisation."""

    def __init__(self, interval: float = 0.5) -> None:
        super().__init__(daemon=True)
        self.interval = interval
        self.samples: list[dict] = []
        self._stop_evt = threading.Event()

    def run(self) -> None:
        while not self._stop_evt.is_set():
            sample = query_nvidia_smi()
            if sample:
                self.samples.append(sample)
            self._stop_evt.wait(self.interval)

    def stop(self) -> dict:
        self._stop_evt.set()
        self.join(timeout=5)
        if not self.samples:
            return {}
        return {
            "gpuName": self.samples[-1]["gpu_name"],
            "driver": self.samples[-1]["driver"],
            "peakVramMb": max(s["vram_mb"] for s in self.samples),
            "vramTotalMb": self.samples[-1]["vram_total_mb"],
            "peakUtilPct": max(s["gpu_util_pct"] for s in self.samples),
            "avgUtilPct": round(statistics.fmean(s["gpu_util_pct"] for s in self.samples), 1),
            "peakTempC": max(s["temp_c"] for s in self.samples),
            "samples": len(self.samples),
        }


# --------------------------------------------------------------------------- Godot execution


NVIDIA_X_MODULE_DIRS = (
    "/usr/lib/xorg/modules/drivers",
    "/usr/lib/x86_64-linux-gnu/nvidia/xorg",
    "/usr/lib64/xorg/modules/drivers",
    "/usr/lib/nvidia/xorg",
)
NVIDIA_ICD_MANIFESTS = (
    "/usr/share/vulkan/icd.d/nvidia_icd.json",
    "/etc/vulkan/icd.d/nvidia_icd.json",
)
NVIDIA_DRIVER_URLS = (
    "https://us.download.nvidia.com/tesla/{v}/NVIDIA-Linux-x86_64-{v}.run",
    "https://us.download.nvidia.com/XFree86/Linux-x86_64/{v}/NVIDIA-Linux-x86_64-{v}.run",
)
XORG_DISPLAY = ":99"
XORG_LOG = WORK_DIR / "Xorg.99.log"
_DISPLAY_STATE: dict = {}


REPORT_RESERVE_SEC = 45  # render diff, artifact encoding and the callback after the last Godot run


def time_left() -> int | None:
    """Seconds until FRAMEGATE_DEADLINE_EPOCH (set by the VM from its hard TTL), or None locally."""
    deadline = os.environ.get("FRAMEGATE_DEADLINE_EPOCH", "").strip()
    if not deadline:
        return None
    try:
        return int(float(deadline) - time.time())
    except ValueError:
        return None


def capped_timeout(wanted: int, what: str) -> int:
    """Caps a step's timeout so the runner can still report before the VM's hard TTL."""
    left = time_left()
    if left is None:
        return wanted
    left -= REPORT_RESERVE_SEC
    if left < 20:
        raise RunnerError(f"No time left before the VM TTL to run {what}; raise Hard VM TTL (Minutes).")
    return min(wanted, left)


def nvidia_bus_id_to_xorg(pci_bus_id: str) -> str:
    """'00000000:00:03.0' (nvidia-smi, hex) -> 'PCI:0@0:3:0' (Xorg BusID, decimal)."""
    m = re.fullmatch(r"\s*([0-9a-fA-F]+):([0-9a-fA-F]+):([0-9a-fA-F]+)\.([0-7])\s*", pci_bus_id)
    if not m:
        raise RunnerError(f"Cannot parse GPU PCI bus id '{pci_bus_id}'.")
    domain, bus, dev, fn = (int(x, 16) for x in m.groups())
    return f"PCI:{bus}@{domain}:{dev}:{fn}"


def xorg_nvidia_config(bus_id: str, resolution: str, module_paths: list) -> str:
    """
    Headless Xorg config on the NVIDIA driver: no monitor, one virtual screen.
    No UseDisplayDevice "None": datacenter GPUs without outputs (L4, T4) use the driver's virtual
    display subsystem, which rejects that option ("not supported with virtual display").
    """
    width, height = resolution.lower().split("x")
    return f"""Section "Files"
    ModulePath "{','.join(module_paths)}"
EndSection
Section "ServerFlags"
    Option "AutoAddDevices" "false"
    Option "AutoAddGPU" "false"
    Option "DontVTSwitch" "true"
EndSection
Section "ServerLayout"
    Identifier "Layout0"
    Screen 0 "Screen0"
EndSection
Section "Device"
    Identifier "Device0"
    Driver "nvidia"
    BusID "{bus_id}"
    Option "AllowEmptyInitialConfiguration" "true"
    Option "HardDPMS" "false"
EndSection
Section "Screen"
    Identifier "Screen0"
    Device "Device0"
    DefaultDepth 24
    Option "AllowEmptyInitialConfiguration" "true"
    SubSection "Display"
        Depth 24
        Virtual {int(width)} {int(height)}
    EndSubSection
EndSection
"""


def _find_nvidia_x_modules(driver_version: str) -> pathlib.Path:
    """
    Directory holding nvidia_drv.so (+ libglxserver_nvidia.so) for the host driver version.
    nvidia-container-toolkit mounts them with the 'display' capability when the host has them;
    otherwise they are extracted from the matching NVIDIA installer (same version as the kernel module).
    """
    for d in NVIDIA_X_MODULE_DIRS:
        if (pathlib.Path(d) / "nvidia_drv.so").is_file():
            CONSOLE.log(f"Xorg: using NVIDIA X driver mounted from the host ({d}).")
            return pathlib.Path(d).parent if pathlib.Path(d).name == "drivers" else pathlib.Path(d)
    target = WORK_DIR / "nvidia-x" / "modules"
    if (target / "drivers" / "nvidia_drv.so").is_file():
        return target
    installer = WORK_DIR / f"NVIDIA-Linux-x86_64-{driver_version}.run"
    errors = []
    for template in NVIDIA_DRIVER_URLS:
        url = template.format(v=driver_version)
        proc = subprocess.run(["curl", "-fsSL", "--retry", "2", "-o", str(installer), url],
                              capture_output=True, text=True, timeout=capped_timeout(300, "the NVIDIA installer download"))
        if proc.returncode == 0:
            CONSOLE.log(f"Xorg: downloaded NVIDIA {driver_version} installer for its X driver ({url}).")
            break
        errors.append(f"{url}: {proc.stderr.strip()[:120]}")
    else:
        raise RunnerError("NVIDIA X driver not mounted and installer download failed: " + " | ".join(errors))
    extract = WORK_DIR / "nvidia-installer"
    shutil.rmtree(extract, ignore_errors=True)
    proc = subprocess.run(["sh", str(installer), "--extract-only", "--target", str(extract)],
                          capture_output=True, text=True, timeout=300)
    installer.unlink(missing_ok=True)
    drv = extract / "nvidia_drv.so"
    if proc.returncode != 0 or not drv.is_file():
        raise RunnerError(f"Could not extract nvidia_drv.so from the NVIDIA installer: {proc.stderr.strip()[:200]}")
    (target / "drivers").mkdir(parents=True, exist_ok=True)
    (target / "extensions").mkdir(parents=True, exist_ok=True)
    shutil.copy(drv, target / "drivers" / "nvidia_drv.so")
    glx = extract / f"libglxserver_nvidia.so.{driver_version}"
    if glx.is_file():
        shutil.copy(glx, target / "extensions" / "libglxserver_nvidia.so")
    _install_missing_nvidia_libs(extract, driver_version)
    shutil.rmtree(extract, ignore_errors=True)
    return target


def _install_missing_nvidia_libs(extract: pathlib.Path, driver_version: str,
                                 lib_dir: pathlib.Path = pathlib.Path("/usr/lib/x86_64-linux-gnu")) -> list:
    """
    The container toolkit mounts the userspace libraries Vulkan needs, but not all of those the
    X driver's GLX module links against (e.g. libnvidia-tls). Copy the missing ones from the
    installer of the same driver version; libraries already mounted from the host are kept.
    """
    installed = []
    # libGLX_nvidia is the Vulkan ICD itself: without it the loader silently falls back to llvmpipe.
    libs = [p for pat in ("libnvidia-*.so.{v}", "libGLX_nvidia.so.{v}", "libEGL_nvidia.so.{v}")
            for p in extract.glob(pat.format(v=driver_version))]
    for lib in sorted(libs):
        dest = lib_dir / lib.name
        if dest.exists():
            continue
        shutil.copy(lib, dest)
        installed.append(lib.name)
    if installed:
        subprocess.run(["ldconfig"], capture_output=True, timeout=60)
        CONSOLE.log(f"Xorg: installed {len(installed)} NVIDIA libraries missing from the container mounts.")
    return installed


def _xorg_log_tail(lines: int = 12) -> str:
    try:
        text = XORG_LOG.read_text(encoding="utf-8", errors="replace").splitlines()
    except OSError:
        return "(no Xorg log)"
    errors = [ln for ln in text if "(EE)" in ln]
    return " | ".join((errors or text)[-lines:])[:700]


def start_nvidia_xorg(resolution: str) -> str:
    """
    Starts a headless Xorg server on the NVIDIA driver and returns its DISPLAY.
    The NVIDIA Vulkan driver cannot present to Xvfb (Godot hangs creating its swapchain),
    so a real NVIDIA GPU needs a real X server.
    """
    if _DISPLAY_STATE.get("display"):
        return _DISPLAY_STATE["display"]
    xorg = shutil.which("Xorg")
    if not xorg:
        raise RunnerError("NVIDIA GPU present but Xorg is not installed in the runner image.")
    try:
        out = subprocess.check_output(
            ["nvidia-smi", "--query-gpu=pci.bus_id,driver_version", "--format=csv,noheader"],
            text=True, timeout=10, stderr=subprocess.DEVNULL,
        ).strip().splitlines()[0]
    except Exception as exc:  # noqa: BLE001
        raise RunnerError(f"nvidia-smi could not report the GPU bus id: {exc}") from exc
    pci, driver = [p.strip() for p in out.split(",")[:2]]
    modules = _find_nvidia_x_modules(driver)
    WORK_DIR.mkdir(parents=True, exist_ok=True)
    conf = WORK_DIR / "xorg-nvidia.conf"
    conf.write_text(
        xorg_nvidia_config(nvidia_bus_id_to_xorg(pci), resolution, [str(modules), "/usr/lib/xorg/modules"]),
        encoding="utf-8",
    )
    proc = subprocess.Popen(
        [xorg, XORG_DISPLAY, "-config", str(conf), "-noreset", "-nolisten", "tcp",
         "-novtswitch", "-sharevts", "-logfile", str(XORG_LOG), "+extension", "GLX"],
        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
    )
    socket = pathlib.Path("/tmp/.X11-unix") / f"X{XORG_DISPLAY.lstrip(':')}"
    for _ in range(60):
        if proc.poll() is not None:
            raise RunnerError(f"Xorg on the NVIDIA driver exited ({proc.returncode}): {_xorg_log_tail()}")
        if socket.exists():
            break
        time.sleep(0.5)
    else:
        proc.kill()
        raise RunnerError(f"Xorg on the NVIDIA driver did not start within 30s: {_xorg_log_tail()}")
    _DISPLAY_STATE.update({"display": XORG_DISPLAY, "proc": proc})
    CONSOLE.log(f"Xorg {XORG_DISPLAY} started on NVIDIA driver {driver} (GPU {pci}).")
    _DISPLAY_STATE["vk_env"] = require_nvidia_vulkan(XORG_DISPLAY)
    return XORG_DISPLAY


def nvidia_icd_manifest() -> str:
    """The NVIDIA Vulkan ICD manifest: the toolkit-mounted one if present, else the image's own."""
    for path in NVIDIA_ICD_MANIFESTS:
        if pathlib.Path(path).is_file():
            return path
    raise RunnerError("NVIDIA GPU present but no NVIDIA Vulkan ICD manifest (nvidia_icd.json) in the container.")


def _vulkan_devices(env: dict) -> tuple:
    try:
        vk = subprocess.run(["vulkaninfo", "--summary"], capture_output=True, text=True, timeout=60,
                            env=env, errors="replace")
    except subprocess.TimeoutExpired:
        return [], "vulkaninfo timed out after 60s"
    return [n.strip() for n in re.findall(r"deviceName\s*=\s*(.+)", vk.stdout)], vk.stdout + vk.stderr


def require_nvidia_vulkan(display: str) -> dict:
    """
    Pins the Vulkan loader to the NVIDIA ICD and checks it enumerates the GPU. Without this a
    broken NVIDIA ICD lets Godot fall back to Mesa llvmpipe, which renders a 1080p scene so slowly
    that the run hits its timeout instead of reporting the real cause.
    """
    manifest = nvidia_icd_manifest()
    vk_env = {"VK_DRIVER_FILES": manifest, "VK_ICD_FILENAMES": manifest}
    env = {**os.environ, "DISPLAY": display, **vk_env}
    names, _ = _vulkan_devices(env)
    CONSOLE.log(f"Vulkan devices on {display} via {manifest}: {', '.join(names) or 'none'}")
    if any("nvidia" in n.lower() for n in names):
        return vk_env
    _, debug = _vulkan_devices({**env, "VK_LOADER_DEBUG": "error,warn,driver"})
    lines = [ln for ln in debug.splitlines() if re.search(r"error|warn|fail|libGLX|cannot|not found", ln, re.I)]
    raise RunnerError(
        f"NVIDIA Vulkan driver not usable in the container (Godot would fall back to llvmpipe); "
        f"devices: {', '.join(names) or 'none'}; loader: {' | '.join(lines[-8:])[:600] or debug[-600:]}"
    )


def _display_setup(resolution: str) -> tuple:
    """Returns (command prefix, extra env) giving Godot a windowing surface for Vulkan."""
    if os.environ.get("DISPLAY") or os.environ.get("WAYLAND_DISPLAY"):
        return [], {}
    if query_nvidia_smi():
        display = start_nvidia_xorg(resolution)
        return [], {"DISPLAY": display, **_DISPLAY_STATE.get("vk_env", {})}
    # No NVIDIA GPU (CPU tier): Mesa lavapipe presents fine to a virtual framebuffer.
    if not shutil.which("xvfb-run"):
        raise RunnerError("No DISPLAY and xvfb-run is not installed; cannot create a render surface.")
    return ["xvfb-run", "-a", "-s", f"-screen 0 {resolution}x24 -nolisten tcp"], {}


def _as_text(value) -> str:
    if value is None:
        return ""
    return value.decode("utf-8", "replace") if isinstance(value, bytes) else str(value)


def _run_godot(args: list, resolution: str, log_path: pathlib.Path, timeout: int) -> subprocess.CompletedProcess:
    prefix, extra_env = _display_setup(resolution)
    cmd = [*prefix, GODOT_BIN, *args]
    requested = timeout
    timeout = capped_timeout(timeout, f"Godot ({log_path.parent.name}/{log_path.name})")
    env = {**os.environ, **extra_env}
    try:
        proc = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout, errors="replace", env=env)
    except FileNotFoundError as exc:
        raise RunnerError(f"Godot binary '{GODOT_BIN}' not found in the runner image.") from exc
    except subprocess.TimeoutExpired as exc:
        log_path.write_text(
            f"$ {' '.join(cmd)}\n# TIMEOUT after {timeout}s\n{_as_text(exc.stdout)}\n{_as_text(exc.stderr)}",
            encoding="utf-8",
        )
        cut = "" if timeout == requested else " (capped by the VM TTL)"
        raise RunnerError(f"Godot did not finish within {timeout}s{cut} (hung scene or GPU stall).") from exc
    log_path.write_text(f"$ {' '.join(cmd)}\n{proc.stdout}\n{proc.stderr}", encoding="utf-8")
    return proc


def failure_log_artifacts(limit_bytes: int = 200_000) -> list:
    """Engine / X server logs written before a failure, so a BLOCKED run still carries evidence."""
    paths = sorted((WORK_DIR / "out").glob("**/*.log")) if (WORK_DIR / "out").is_dir() else []
    if XORG_LOG.is_file():
        paths.append(XORG_LOG)
    arts = []
    for path in paths[:6]:
        data = path.read_bytes()[-limit_bytes:]
        if not data.strip():
            continue
        rel = path.relative_to(WORK_DIR) if path.is_relative_to(WORK_DIR) else path.name
        name = _safe(str(rel).replace("/", "-"))
        arts.append(_artifact("logs", f"Failure log: {rel}", "Log captured before the run failed.",
                              "text/plain", f"framegate-failure-{name}", data))
    return arts


def import_project(project: pathlib.Path, resolution: str, out_dir: pathlib.Path) -> None:
    """Runs the editor import step so textures/meshes are available in a fresh checkout."""
    proc = _run_godot(
        ["--headless", "--path", str(project), "--import"], resolution, out_dir / "import.log", timeout=600
    )
    if proc.returncode != 0:
        CONSOLE.log(f"godot --import exited with {proc.returncode}; continuing (see import.log).")


def run_scene_benchmark(project: pathlib.Path, params: dict, out_dir: pathlib.Path, label: str) -> dict:
    """Runs the harness and returns its bench.json plus parsed engine log statistics."""
    out_dir.mkdir(parents=True, exist_ok=True)
    harness_dir = project / ".framegate"
    harness_dir.mkdir(exist_ok=True)
    shutil.copy(HARNESS_SRC, harness_dir / "framegate_harness.gd")

    import_project(project, params["resolution"], out_dir)

    user_args = [
        f"--warmup={params['warmupFrames']}",
        f"--frames={params['frames']}",
        f"--capture={','.join(str(c) for c in params['captureFrames'])}",
        f"--out={out_dir}",
    ]
    if params.get("scene"):
        user_args.append(f"--scene={params['scene']}")
    args = [
        "--path", str(project),
        "--rendering-driver", "vulkan",
        "--fixed-fps", "60",
        "--disable-vsync",
        "--resolution", params["resolution"],
        "-s", "res://.framegate/framegate_harness.gd",
        "--", *user_args,
    ]
    CONSOLE.log(f"$ {GODOT_BIN} {' '.join(args)}   # {label}")
    total_frames = params["warmupFrames"] + params["frames"]
    timeout = int(os.environ.get("FRAMEGATE_BENCH_TIMEOUT_SEC", str(max(240, total_frames * 2))))
    log_path = out_dir / "godot.log"
    proc = _run_godot(args, params["resolution"], log_path, timeout=timeout)
    log_text = log_path.read_text(encoding="utf-8", errors="replace")

    bench_file = out_dir / "bench.json"
    if not bench_file.is_file():
        tail = " | ".join(log_text.strip().splitlines()[-4:])
        raise RunnerError(f"Godot produced no benchmark result for {label} (exit {proc.returncode}): {tail[:500]}")
    bench = json.loads(bench_file.read_text(encoding="utf-8"))
    if not bench.get("ok"):
        raise RunnerError(f"Harness failed for {label}: {bench.get('error', 'unknown error')}")
    if not bench.get("frameTimesMs"):
        raise RunnerError(f"Harness measured no frames for {label}.")

    lines = log_text.splitlines()
    error_lines = [
        line.strip()
        for i, line in enumerate(lines)
        # Godot prints the source location ("at: ...") on the following line.
        if ENGINE_ERROR_RE.match(line.strip()) and not BENIGN_ERROR_RE.search(" ".join(lines[i:i + 2]))
    ]
    shader_lines = [line.strip() for line in log_text.splitlines() if SHADER_ERROR_RE.search(line)]
    bench["engineErrors"] = len(error_lines)
    bench["shaderErrors"] = len(shader_lines)
    bench["errorLines"] = (shader_lines + [e for e in error_lines if e not in shader_lines])[:12]
    bench["exitCode"] = proc.returncode
    bench["logPath"] = str(log_path)
    return bench


def summarize_frames(frame_times_ms: list) -> dict:
    """Standard frame statistics from wall-clock per-frame times."""
    times = [float(t) for t in frame_times_ms if t and t > 0]
    if not times:
        raise RunnerError("No valid frame times to summarise.")
    ordered = sorted(times)
    worst_n = max(1, len(ordered) // 100)
    worst = ordered[-worst_n:]
    p99 = ordered[min(len(ordered) - 1, int(round(0.99 * (len(ordered) - 1))))]
    buckets = min(40, len(times))
    size = len(times) / buckets
    series = []
    for b in range(buckets):
        chunk = times[int(b * size): max(int(b * size) + 1, int((b + 1) * size))]
        series.append(round(1000.0 / statistics.fmean(chunk), 1))
    return {
        "avgFps": round(1000.0 / statistics.fmean(times), 1),
        "onePercentLowFps": round(1000.0 / statistics.fmean(worst), 1),
        "p99FrameTimeMs": round(p99, 2),
        "avgFrameTimeMs": round(statistics.fmean(times), 2),
        "maxFrameTimeMs": round(ordered[-1], 2),
        "fpsSeries": series,
        "frames": len(times),
    }


def detect_spikes(frame_times_ms: list, limit: int = 4) -> list:
    """Frame-time spikes (> 1.75x median) with their position on the measured timeline."""
    times = [float(t) for t in frame_times_ms if t and t > 0]
    if len(times) < 10:
        return []
    median = statistics.median(times)
    elapsed = 0.0
    spikes = []
    for t in times:
        elapsed += t
        if t > median * 1.75:
            spikes.append({"timeSec": round(elapsed / 1000.0, 2), "frameTimeMs": round(t, 1)})
    spikes.sort(key=lambda s: s["frameTimeMs"], reverse=True)
    top = sorted(spikes[:limit], key=lambda s: s["timeSec"])
    events = [
        {
            "timeSec": s["timeSec"],
            "label": f"Frame spike {s['frameTimeMs']} ms ({s['frameTimeMs'] / median:.1f}x median)",
            "frameTimeMs": s["frameTimeMs"],
            "severity": "spike",
        }
        for s in top
    ]
    if not events:
        events.append(
            {
                "timeSec": round(elapsed / 2000.0, 2),
                "label": f"No spikes above 1.75x median ({median:.1f} ms)",
                "frameTimeMs": round(median, 1),
                "severity": "nominal",
            }
        )
    return events


# --------------------------------------------------------------------------- render diff


def _ssim(a, b) -> float:
    """Mean SSIM over non-overlapping 8x8 luminance blocks (Wang et al. constants)."""
    import numpy as np

    h, w = (a.shape[0] // 8) * 8, (a.shape[1] // 8) * 8
    if h == 0 or w == 0:
        return 1.0
    def blocks(x):
        return x[:h, :w].reshape(h // 8, 8, w // 8, 8).swapaxes(1, 2).reshape(-1, 64)
    xa, xb = blocks(a), blocks(b)
    mu_a, mu_b = xa.mean(axis=1), xb.mean(axis=1)
    var_a, var_b = xa.var(axis=1), xb.var(axis=1)
    cov = ((xa - mu_a[:, None]) * (xb - mu_b[:, None])).mean(axis=1)
    c1, c2 = (0.01 * 255) ** 2, (0.03 * 255) ** 2
    ssim = ((2 * mu_a * mu_b + c1) * (2 * cov + c2)) / ((mu_a**2 + mu_b**2 + c1) * (var_a + var_b + c2))
    return float(np.clip(ssim.mean(), -1.0, 1.0))


def compute_render_diff(baseline_png: pathlib.Path, candidate_png: pathlib.Path, threshold: int, out_png: pathlib.Path) -> dict:
    """Pixel diff of two captures of the same simulation frame. Writes a heatmap PNG."""
    import numpy as np
    from PIL import Image

    base_img = Image.open(baseline_png).convert("RGB")
    cand_img = Image.open(candidate_png).convert("RGB")
    resized = base_img.size != cand_img.size
    if resized:
        base_img = base_img.resize(cand_img.size, Image.BILINEAR)
    base = np.asarray(base_img, dtype=np.float32)
    cand = np.asarray(cand_img, dtype=np.float32)

    delta = np.abs(base - cand).mean(axis=2)
    changed = delta > threshold
    luma = np.array([0.299, 0.587, 0.114], dtype=np.float32)
    ssim = _ssim(base @ luma, cand @ luma)

    # Heatmap: dimmed candidate luminance for orientation, changed pixels amber -> red -> white.
    gray = (cand @ luma) * 0.25
    heat = np.stack([gray, gray + 4, gray + 10], axis=2)
    norm = np.clip((delta - threshold) / 110.0, 0.0, 1.0)
    hot = np.stack([np.full_like(norm, 255.0), 60.0 + norm * 150.0, 20.0 + norm**3 * 200.0], axis=2)
    heat[changed] = hot[changed]
    Image.fromarray(np.clip(heat, 0, 255).astype(np.uint8)).save(out_png, optimize=True)

    ys, xs = np.nonzero(changed)
    bbox = [int(xs.min()), int(ys.min()), int(xs.max()), int(ys.max())] if xs.size else None
    return {
        "changedPixelPct": round(float(changed.mean()) * 100.0, 3),
        "meanAbsDelta": round(float(delta.mean()), 3),
        "maxDelta": int(delta.max()),
        "ssim": round(ssim, 5),
        "threshold": threshold,
        "width": cand_img.size[0],
        "height": cand_img.size[1],
        "baselineResized": resized,
        "changedBBox": bbox,
    }


def _encode_preview(png_path: pathlib.Path, max_width: int, fmt: str = "JPEG") -> bytes:
    from PIL import Image

    img = Image.open(png_path).convert("RGB")
    if img.size[0] > max_width:
        img = img.resize((max_width, round(img.size[1] * max_width / img.size[0])), Image.LANCZOS)
    buf = io.BytesIO()
    if fmt == "JPEG":
        img.save(buf, "JPEG", quality=86, optimize=True)
    else:
        img.save(buf, "PNG", optimize=True)
    return buf.getvalue()


# --------------------------------------------------------------------------- video capture


def record_flythrough(project: pathlib.Path, params: dict, out_dir: pathlib.Path) -> dict:
    """Records the scene with Godot Movie Maker (fixed 30 FPS) and transcodes it with ffmpeg."""
    if not shutil.which("ffmpeg"):
        raise RunnerError("ffmpeg is not installed in the runner image; cannot encode the video.")
    seconds = params["videoSeconds"]
    fps = 30
    avi = out_dir / "flythrough.avi"
    args = [
        "--path", str(project),
        "--rendering-driver", "vulkan",
        "--resolution", "1280x720",
        "--write-movie", str(avi),
        "--fixed-fps", str(fps),
        "--quit-after", str(seconds * fps),
    ]
    if params.get("scene"):
        args.append(params["scene"])
    CONSOLE.log(f"$ {GODOT_BIN} {' '.join(args)}")
    proc = _run_godot(args, "1280x720", out_dir / "movie.log", timeout=max(180, seconds * 40))
    if not avi.is_file() or avi.stat().st_size == 0:
        raise RunnerError(f"Godot Movie Maker wrote no video (exit {proc.returncode}); see movie.log.")

    mp4 = out_dir / "flythrough.mp4"
    encoder = "libx264"
    for crf, width in ((27, 1280), (31, 960), (35, 640)):
        cmd = [
            "ffmpeg", "-y", "-loglevel", "error", "-i", str(avi), "-an",
            "-vf", f"scale={width}:-2", "-c:v", encoder, "-preset", "medium", "-crf", str(crf),
            "-pix_fmt", "yuv420p", "-movflags", "+faststart", str(mp4),
        ]
        enc = subprocess.run(cmd, capture_output=True, text=True, timeout=300)
        if enc.returncode != 0:
            raise RunnerError(f"ffmpeg failed: {enc.stderr.strip()[:300]}")
        if mp4.stat().st_size <= 1_400_000:
            break
    CONSOLE.log(f"$ ffmpeg -i flythrough.avi -c:v {encoder} -crf {crf} -> {mp4.stat().st_size // 1024} KB")
    avi.unlink(missing_ok=True)
    return {
        "path": mp4,
        "durationSec": float(seconds),
        "fps": fps,
        "codec": "H.264 (libx264)",
        "width": width,
        "crf": crf,
        "sizeBytes": mp4.stat().st_size,
    }


# --------------------------------------------------------------------------- CUDA / script workload


def run_compute_workload(repo_root: pathlib.Path, policy: dict, out_dir: pathlib.Path) -> tuple:
    """Runs the repository's GPU workload script. Returns (results, log_text)."""
    compute = policy.get("compute") if isinstance(policy.get("compute"), dict) else {}
    names = [compute.get("script")] if compute.get("script") else ["framegate_workload.py", "gpu_workload.py"]
    script = None
    for name in names:
        candidate = (repo_root / str(name)).resolve()
        if repo_root.resolve() in candidate.parents and candidate.is_file():
            script = candidate
            break
    if script is None:
        raise RunnerError(
            f"No compute workload script in the repository (looked for {', '.join(str(n) for n in names)}). "
            f"Add one or set compute.script in {POLICY_FILE}."
        )
    out_json = out_dir / "compute_metrics.json"
    extra = [str(a) for a in compute.get("args", [])] if isinstance(compute.get("args"), list) else []
    cmd = [sys.executable, str(script), "--emit-json", str(out_json), *extra]
    CONSOLE.log(f"$ {' '.join(cmd)}")
    timeout = int(_num(compute.get("timeoutSeconds"), 10, 3600) or 420)
    try:
        proc = subprocess.run(cmd, cwd=script.parent, capture_output=True, text=True, timeout=timeout, errors="replace")
    except subprocess.TimeoutExpired as exc:
        raise RunnerError(f"Compute workload exceeded {timeout}s.") from exc
    log_text = f"$ {' '.join(cmd)}\n{proc.stdout}\n{proc.stderr}"
    results: dict = {}
    if out_json.is_file():
        try:
            loaded = json.loads(out_json.read_text(encoding="utf-8"))
            if isinstance(loaded, dict):
                results = {k: v for k, v in loaded.items() if isinstance(v, (int, float, str))}
        except json.JSONDecodeError as exc:
            raise RunnerError(f"Workload wrote invalid JSON to --emit-json: {exc}") from exc
    elif proc.returncode == 0:
        raise RunnerError("Workload exited 0 but wrote no --emit-json metrics file.")
    results["exitCode"] = proc.returncode
    for line in (proc.stdout + proc.stderr).strip().splitlines()[-12:]:
        CONSOLE.log(line)
    return results, log_text


# --------------------------------------------------------------------------- orchestration


def _artifact(kind: str, title: str, description: str, mime: str, filename: str | None = None,
              data: bytes | None = None, metrics: dict | None = None, role: str | None = None) -> dict:
    art = {"kind": kind, "title": title, "description": description, "mimeType": mime}
    if filename:
        art["filename"] = filename
    if data is not None:
        art["base64Data"] = base64.b64encode(data).decode("ascii")
        art["sizeBytes"] = len(data)
    if metrics:
        art["metrics"] = metrics
    if role:
        art["role"] = role
    return art


def _safe(name: str) -> str:
    return re.sub(r"[^a-zA-Z0-9._-]", "-", name)[:60] or "ref"


def prepare_sources(plan: dict, build_id: str) -> dict:
    """Checks out candidate (+ baseline) or falls back to the bundled sample project."""
    repo_url = os.environ.get("PROJECT_REPO_URL", "").strip()
    source_ref = (plan.get("packaging") or {}).get("sourceRef") or build_id
    if WORK_DIR.exists():
        shutil.rmtree(WORK_DIR)
    WORK_DIR.mkdir(parents=True)

    if not repo_url:
        candidate = WORK_DIR / "candidate"
        shutil.copytree(SAMPLE_PROJECT, candidate)
        CONSOLE.log("PROJECT_REPO_URL not set: benchmarking the bundled sample project, no baseline render.")
        return {"candidate": candidate, "baseline": None, "sourceRef": "bundled-sample", "candidateSha": None,
                "baselineRef": None, "baselineSha": None, "repoUrl": None}

    candidate = WORK_DIR / "candidate"
    sha = checkout_ref(repo_url, source_ref, candidate)
    return {"candidate": candidate, "baseline": None, "sourceRef": source_ref, "candidateSha": sha,
            "baselineRef": None, "baselineSha": None, "repoUrl": repo_url}


def checkout_baseline(sources: dict, baseline_ref: str) -> None:
    if not sources["repoUrl"] or not baseline_ref:
        return
    baseline_ref = os.environ.get("BASELINE_REF", "").strip() or baseline_ref
    dest = WORK_DIR / "baseline"
    try:
        sha = checkout_ref(sources["repoUrl"], baseline_ref, dest)
    except RunnerError as exc:
        CONSOLE.log(f"Baseline unavailable, render diff skipped: {exc}")
        return
    sources.update({"baseline": dest, "baselineRef": baseline_ref, "baselineSha": sha})


def execute_scene_workload(plan: dict, policy: dict, sources: dict, scene_name: str, requested: list) -> dict:
    params = resolve_bench_params(plan, policy)
    out_root = WORK_DIR / "out"
    project_hint = params.get("project") or os.environ.get("PROJECT_SUBDIR", "")
    cand_project = find_godot_project(sources["candidate"], project_hint)
    checkout_baseline(sources, str(params["baselineRef"]))

    sampler = GpuSampler()
    sampler.start()
    try:
        cand = run_scene_benchmark(cand_project, params, out_root / "candidate", f"candidate {sources['sourceRef']}")
    finally:
        gpu = sampler.stop()
    stats = summarize_frames(cand["frameTimesMs"])
    software = bool(SOFTWARE_ADAPTER_RE.search(cand.get("adapterName", "")))
    CONSOLE.log(
        f"candidate: {stats['avgFps']} FPS avg, {stats['onePercentLowFps']} FPS 1% low, "
        f"p99 {stats['p99FrameTimeMs']} ms over {stats['frames']} frames on {cand.get('adapterName')}"
    )
    if software:
        CONSOLE.log("WARNING: Vulkan adapter is a software rasteriser; FPS does not represent GPU performance.")

    artifacts: list = []
    budget = MAX_INLINE_ARTIFACT_BYTES
    baseline_stats = None
    diff = None
    visual_diff_pct = None

    base = None
    if sources["baseline"] is not None:
        try:
            base_project = find_godot_project(sources["baseline"], project_hint)
            base = run_scene_benchmark(base_project, params, out_root / "baseline", f"baseline {sources['baselineRef']}")
            baseline_stats = summarize_frames(base["frameTimesMs"])
            CONSOLE.log(f"baseline {sources['baselineRef']}: {baseline_stats['avgFps']} FPS avg, "
                        f"{baseline_stats['onePercentLowFps']} FPS 1% low")
        except RunnerError as exc:
            CONSOLE.log(f"Baseline run failed, render diff skipped: {exc}")
            base = None

    cand_caps = {c["frame"]: pathlib.Path(c["path"]) for c in cand.get("captures", [])}
    if "screenshots" in requested and not cand_caps:
        raise RunnerError("Harness captured no screenshots.")

    if base is not None and cand_caps:
        base_caps = {c["frame"]: pathlib.Path(c["path"]) for c in base.get("captures", [])}
        per_frame = []
        for frame in sorted(set(cand_caps) & set(base_caps)):
            diff_png = out_root / f"diff_{frame}.png"
            d = compute_render_diff(base_caps[frame], cand_caps[frame], params["pixelThreshold"], diff_png)
            d.update({"frame": frame, "diffPath": str(diff_png)})
            per_frame.append(d)
            CONSOLE.log(f"render diff frame {frame}: {d['changedPixelPct']}% px changed, SSIM {d['ssim']}")
        if per_frame:
            worst = max(per_frame, key=lambda d: d["changedPixelPct"])
            visual_diff_pct = worst["changedPixelPct"]
            diff = {**{k: v for k, v in worst.items() if k != "diffPath"},
                    "frames": [{"frame": d["frame"], "changedPixelPct": d["changedPixelPct"], "ssim": d["ssim"]}
                               for d in per_frame],
                    "baselineRef": sources["baselineRef"], "baselineSha": sources["baselineSha"]}
            if "screenshots" in requested:
                ref = _safe(sources["sourceRef"])
                common = {"resolution": f"{worst['width']}x{worst['height']}", "frame": worst["frame"],
                          "changedPixelPct": worst["changedPixelPct"], "ssim": worst["ssim"]}
                for role, path, fmt, ext, title in (
                    ("baseline", base_caps[worst["frame"]], "JPEG", "jpg", f"Baseline render ({sources['baselineRef']})"),
                    ("candidate", cand_caps[worst["frame"]], "JPEG", "jpg", f"Candidate render ({sources['sourceRef']})"),
                    ("diff", pathlib.Path(worst["diffPath"]), "PNG", "png",
                     f"Pixel diff heatmap ({sources['sourceRef']} vs {sources['baselineRef']})"),
                ):
                    data = _encode_preview(path, 1280, fmt)
                    if len(data) > budget:
                        data = _encode_preview(path, 640, "JPEG")
                        ext, fmt = "jpg", "JPEG"
                    budget -= len(data)
                    artifacts.append(_artifact(
                        "screenshots", title,
                        f"Frame {worst['frame']} of '{scene_name}': {worst['changedPixelPct']}% pixels differ "
                        f"(threshold {worst['threshold']}/255), SSIM {worst['ssim']}.",
                        "image/jpeg" if fmt == "JPEG" else "image/png",
                        f"framegate-{role}-{ref}-f{worst['frame']}.{ext}", data, common, role))
    elif "screenshots" in requested and cand_caps:
        frame = sorted(cand_caps)[len(cand_caps) // 2]
        data = _encode_preview(cand_caps[frame], 1280, "JPEG")
        budget -= len(data)
        artifacts.append(_artifact(
            "screenshots", f"Candidate render ({sources['sourceRef']})",
            f"Frame {frame} of '{scene_name}'. No baseline render available, so no diff was computed.",
            "image/jpeg", f"framegate-candidate-{_safe(sources['sourceRef'])}-f{frame}.jpg", data,
            {"frame": frame, "resolution": params["resolution"]}, "candidate"))

    video_events = None
    if "video" in requested:
        video = record_flythrough(cand_project, params, out_root)
        video_events = detect_spikes(cand["frameTimesMs"])
        meta = {"durationSec": video["durationSec"], "codec": video["codec"], "fps": video["fps"],
                "width": video["width"], "sizeKb": video["sizeBytes"] // 1024}
        if video["sizeBytes"] <= budget:
            budget -= video["sizeBytes"]
            artifacts.append(_artifact(
                "video", f"Scene flythrough ({sources['sourceRef']} · {video['durationSec']:.0f}s {video['fps']} FPS)",
                f"Recorded with Godot Movie Maker on {cand.get('adapterName')}, encoded {video['codec']}.",
                "video/mp4", f"framegate-flythrough-{_safe(sources['sourceRef'])}.mp4",
                video["path"].read_bytes(), meta, "candidate"))
        else:
            artifacts.append(_artifact(
                "video", "Scene flythrough (too large to attach)",
                f"Clip of {video['sizeBytes'] // 1024} KB exceeded the callback payload budget and was not uploaded.",
                "video/mp4", None, None, meta))

    # Raw telemetry is always attached: it is the evidence behind the verdict.
    telemetry = {
        "source": sources["sourceRef"], "commit": sources["candidateSha"],
        "engine": cand.get("engine"), "adapter": cand.get("adapterName"),
        "resolution": params["resolution"], "warmupFrames": params["warmupFrames"],
        "candidate": {**stats, "frameTimesMs": [round(t, 3) for t in cand["frameTimesMs"]],
                      "gpuTimesMs": [round(t, 3) for t in cand.get("gpuTimesMs", [])]},
        "baseline": baseline_stats, "gpu": gpu, "renderDiff": diff,
    }
    data = json.dumps(telemetry).encode("utf-8")
    if len(data) > budget:
        telemetry["candidate"] = stats
        data = json.dumps(telemetry).encode("utf-8")
    artifacts.append(_artifact(
        "fps-telemetry", "Frame-time & GPU telemetry (raw)",
        f"Avg {stats['avgFps']} FPS, 1% low {stats['onePercentLowFps']} FPS, p99 frame "
        f"{stats['p99FrameTimeMs']} ms over {stats['frames']} frames.",
        "application/json", f"framegate-telemetry-{_safe(sources['sourceRef'])}.json", data,
        {"avgFps": stats["avgFps"], "onePercentLowFps": stats["onePercentLowFps"],
         "p99FrameTimeMs": stats["p99FrameTimeMs"], "frames": stats["frames"]}))

    log_text = pathlib.Path(cand["logPath"]).read_text(encoding="utf-8", errors="replace")
    artifacts.append(_artifact(
        "logs", "Godot engine log (candidate)",
        (cand["errorLines"][0][:240] if cand["errorLines"] else "No engine or shader errors reported."),
        "text/plain", f"framegate-godot-{_safe(sources['sourceRef'])}.log",
        log_text[-200_000:].encode("utf-8"),
        {"engineErrors": cand["engineErrors"], "shaderErrors": cand["shaderErrors"], "exitCode": cand["exitCode"]}))
    for line in cand["errorLines"][:6]:
        CONSOLE.log(line)

    peak_vram_gb = None
    vram_source = None
    if gpu.get("peakVramMb") is not None:
        peak_vram_gb, vram_source = round(gpu["peakVramMb"] / 1024.0, 2), "nvidia-smi"
    elif cand.get("peakVideoMemBytes"):
        peak_vram_gb, vram_source = round(cand["peakVideoMemBytes"] / (1024.0**3), 2), "godot-video-mem"

    return {
        "gpuModel": gpu.get("gpuName") or cand.get("adapterName") or "unknown",
        "avgFps": stats["avgFps"],
        "onePercentLowFps": stats["onePercentLowFps"],
        "peakVramGb": peak_vram_gb if peak_vram_gb is not None else 0.0,
        "shaderErrors": cand["shaderErrors"],
        "fpsSeries": stats["fpsSeries"],
        "visualDiffPct": visual_diff_pct,
        "videoEvents": video_events,
        "artifacts": artifacts,
        "measurement": {
            "engine": cand.get("engine"), "adapter": cand.get("adapterName"),
            "adapterVendor": cand.get("adapterVendor"), "vulkanApi": cand.get("adapterApiVersion"),
            "softwareRendering": software, "resolution": params["resolution"],
            "frames": stats["frames"], "warmupFrames": params["warmupFrames"],
            "p99FrameTimeMs": stats["p99FrameTimeMs"], "avgFrameTimeMs": stats["avgFrameTimeMs"],
            "avgGpuTimeMs": round(statistics.fmean(cand["gpuTimesMs"]), 3) if cand.get("gpuTimesMs") else None,
            "engineErrors": cand["engineErrors"], "vramSource": vram_source,
            "gpuDriver": gpu.get("driver"), "gpuPeakUtilPct": gpu.get("peakUtilPct"),
            "sourceRef": sources["sourceRef"], "commit": sources["candidateSha"],
            "projectPath": str(cand_project.relative_to(sources["candidate"])) or ".",
        },
        "baseline": ({"ref": sources["baselineRef"], "commit": sources["baselineSha"],
                      "avgFps": baseline_stats["avgFps"], "onePercentLowFps": baseline_stats["onePercentLowFps"]}
                     if baseline_stats else None),
        "renderDiff": diff,
    }


def execute_compute_workload(policy: dict, sources: dict) -> dict:
    out_dir = WORK_DIR / "out"
    out_dir.mkdir(parents=True, exist_ok=True)
    sampler = GpuSampler()
    sampler.start()
    try:
        results, log_text = run_compute_workload(sources["candidate"], policy, out_dir)
    finally:
        gpu = sampler.stop()
    if gpu.get("peakVramMb") is not None and "peakVramGb" not in results:
        results["peakVramGb"] = round(gpu["peakVramMb"] / 1024.0, 2)
    ref = _safe(sources["sourceRef"])
    artifacts = [
        _artifact("compute-metrics", f"GPU workload metrics ({sources['sourceRef']})",
                  "Metrics emitted by the repository workload script (--emit-json).",
                  "application/json", f"framegate-compute-{ref}.json",
                  json.dumps(results, indent=2).encode("utf-8"), results),
        _artifact("logs", "Workload stdout / stderr",
                  f"Exit code {results['exitCode']}.", "text/plain", f"framegate-compute-{ref}.log",
                  log_text[-200_000:].encode("utf-8"), {"exitCode": results["exitCode"]}),
    ]
    p99 = results.get("p99LatencyMs")
    return {
        "gpuModel": gpu.get("gpuName") or "unknown",
        "avgFps": 0, "onePercentLowFps": 0,
        "peakVramGb": float(results.get("peakVramGb") or 0.0),
        "shaderErrors": 0 if results["exitCode"] == 0 else 1,
        "fpsSeries": [],
        "p99LatencyMs": float(p99) if isinstance(p99, (int, float)) else None,
        "computeResults": results,
        "artifacts": artifacts,
        "measurement": {"sourceRef": sources["sourceRef"], "commit": sources["candidateSha"],
                        "gpuDriver": gpu.get("driver"), "gpuPeakUtilPct": gpu.get("peakUtilPct"),
                        "vramSource": "nvidia-smi" if gpu else "workload"},
    }


def _probe_step(log, title: str, cmd: list, timeout: int) -> str:
    """Runs one diagnostic command, logs its output and returns the combined text."""
    log.write(f"\n===== {title}: {' '.join(cmd)} =====\n")
    log.flush()
    try:
        proc = subprocess.run(cmd, capture_output=True, text=True, timeout=capped_timeout(timeout, title))
        text = f"{proc.stdout}{proc.stderr}\n(exit {proc.returncode})"
    except subprocess.TimeoutExpired as exc:
        text = f"{_as_text(exc.stdout)}{_as_text(exc.stderr)}\n(TIMEOUT after {timeout}s)"
    except FileNotFoundError:
        text = "(command not found)"
    log.write(text + "\n")
    log.flush()
    CONSOLE.log(f"probe {title}: {text.strip().splitlines()[-1] if text.strip() else '(no output)'}")
    return text


def run_gpu_probe() -> dict:
    """
    FRAMEGATE_DIAG=gpu-probe: checks the GPU stack without Xorg and without Godot, to tell a hang
    in the display/engine path apart from a broken driver or VM. Always reports BLOCKED with the log.
    """
    out = WORK_DIR / "out"
    out.mkdir(parents=True, exist_ok=True)
    log_path = out / "gpu-probe.log"
    with log_path.open("w") as log:
        smi = _probe_step(log, "nvidia-smi", ["nvidia-smi"], 30)
        _probe_step(log, "vulkan ICDs", ["sh", "-c", "ls -l /etc/vulkan/icd.d /usr/share/vulkan/icd.d 2>&1"], 10)
        vk = _probe_step(log, "vulkaninfo", ["vulkaninfo", "--summary"], 90)
        _probe_step(log, "dmesg", ["sh", "-c", "dmesg 2>&1 | grep -iE 'nvrm|xid|nvidia' | tail -n 20"], 10)
    devices = [ln.strip() for ln in vk.splitlines() if "deviceName" in ln]
    gpu_ok = "(exit 0)" in smi
    summary = (
        f"Diagnostic GPU probe (no Xorg, no Godot) finished: nvidia-smi {'OK' if gpu_ok else 'FAILED'}; "
        f"Vulkan devices: {', '.join(devices) or 'none'}"
        + ("; vulkaninfo TIMED OUT" if "TIMEOUT" in vk else "")
        + ". Probe log attached."
    )
    raise RunnerError(summary)


def execute_plan(plan: dict, build_id: str, scene_name: str) -> dict:
    workload = plan.get("workloadKind") or "3d-scene-benchmark"
    requested = list(plan.get("requestedArtifacts") or ["screenshots", "fps-telemetry", "logs"])
    sources = prepare_sources(plan, build_id)
    policy = load_repo_policy(sources["candidate"]) if sources["repoUrl"] else {}
    result: dict = {"repoPolicy": None}
    if policy:
        raw = (sources["candidate"] / POLICY_FILE).read_text(encoding="utf-8", errors="replace")
        # Forge re-parses and validates the raw text itself; `sla` is the runner's own reading.
        result["repoPolicy"] = {"raw": raw[:16000], "sla": extract_sla_overrides(policy)}
        CONSOLE.log(f"{POLICY_FILE}: sla overrides {result['repoPolicy']['sla'] or '(none)'}")

    if workload in ("cuda-compute", "custom-gpu-script"):
        if not sources["repoUrl"]:
            raise RunnerError("PROJECT_REPO_URL is required for compute workloads (no repository to run).")
        result.update(execute_compute_workload(policy, sources))
    else:
        if workload == "video-flythrough" and "video" not in requested:
            requested.append("video")
        result.update(execute_scene_workload(plan, policy, sources, scene_name, requested))
    return result


def post_callback(callback_url: str, secret: str, payload: dict) -> None:
    raw = json.dumps(payload).encode("utf-8")
    sig = hmac.new(secret.encode("utf-8"), raw, hashlib.sha256).hexdigest()
    req = urllib.request.Request(
        callback_url,
        data=raw,
        method="POST",
        headers={"Content-Type": "application/json", "X-Framegate-Signature": sig},
    )
    last_exc: Exception | None = None
    for attempt in range(4):
        try:
            with urllib.request.urlopen(req, timeout=60) as resp:
                print(f"[FrameGate] Callback status={resp.status} body={resp.read().decode('utf-8')[:300]}")
                return
        except Exception as exc:  # noqa: BLE001
            last_exc = exc
            print(f"[FrameGate] Callback attempt {attempt + 1} failed: {exc}")
            time.sleep(2 ** attempt * 3)
    raise RuntimeError(f"Callback failed after retries: {last_exc}")


def write_local_output(out_dir: pathlib.Path, payload: dict) -> None:
    """Writes payload.json plus decoded artifacts for local inspection."""
    out_dir.mkdir(parents=True, exist_ok=True)
    slim = json.loads(json.dumps(payload))
    for art in slim.get("artifacts") or []:
        data = art.pop("base64Data", None)
        if data and art.get("filename"):
            (out_dir / art["filename"]).write_bytes(base64.b64decode(data))
    (out_dir / "payload.json").write_text(json.dumps(slim, indent=2), encoding="utf-8")


def main() -> int:
    run_id = os.environ.get("RUN_ID", "run-local")
    issue_key = os.environ.get("ISSUE_KEY", "LOCAL-1")
    build_id = os.environ.get("BUILD_ID", "candidate/head")
    scene_name = os.environ.get("SCENE_NAME", "benchmark scene")
    callback_url = os.environ.get("CALLBACK_URL", "")
    callback_secret = os.environ.get("CALLBACK_SECRET", "")
    local_out = os.environ.get("FRAMEGATE_OUT_DIR", "")
    hourly_usd = float(os.environ.get("GPU_HOURLY_USD", "0.28"))
    plan = decode_execution_plan()

    CONSOLE.log(
        f"Executor starting for {issue_key} ({build_id}) | workload={plan.get('workloadKind', '3d-scene-benchmark')}"
    )
    smi = query_nvidia_smi()
    CONSOLE.log(
        f"nvidia-smi: {smi['gpu_name']} ({int(smi['vram_total_mb'])} MiB) driver {smi['driver']}"
        if smi else "nvidia-smi: no NVIDIA GPU visible in this container"
    )

    start = time.time()
    payload: dict = {
        "runId": run_id,
        "issueKey": issue_key,
        "buildId": build_id,
        "sceneName": scene_name,
        "intent": plan.get("intent"),
        "plan": plan or None,
        "vmTerminated": True,
    }
    exit_code = 0
    try:
        if os.environ.get("FRAMEGATE_DIAG", "").strip() == "gpu-probe":
            run_gpu_probe()
        payload.update(execute_plan(plan, build_id, scene_name))
    except Exception as exc:  # noqa: BLE001 - every failure must reach the gate
        exit_code = 1
        message = str(exc) if isinstance(exc, RunnerError) else f"{type(exc).__name__}: {exc}"
        if not isinstance(exc, RunnerError):
            traceback.print_exc()
        CONSOLE.log(f"FAILED: {message}")
        payload.update({
            "error": message[:900],
            "gpuModel": (smi or {}).get("gpu_name") or "unknown",
            "avgFps": 0, "onePercentLowFps": 0, "peakVramGb": 0, "shaderErrors": 0,
            "fpsSeries": [], "artifacts": [],
        })
        try:
            payload["artifacts"] = failure_log_artifacts()
        except Exception as log_exc:  # noqa: BLE001
            CONSOLE.log(f"Could not collect failure logs: {log_exc}")

    duration = time.time() - start
    payload["durationSec"] = int(round(duration))
    payload["estimatedCostUsd"] = round((duration / 3600.0) * hourly_usd, 4)
    payload["consoleLines"] = CONSOLE.lines[-60:]
    payload = {k: v for k, v in payload.items() if v is not None}

    summary = {k: v for k, v in payload.items() if k not in ("artifacts", "plan", "consoleLines")}
    print("[FrameGate] Execution complete:", json.dumps(summary))
    if local_out:
        write_local_output(pathlib.Path(local_out), payload)
        print(f"[FrameGate] Wrote payload.json and artifacts to {local_out}")
    if callback_url and callback_secret:
        try:
            post_callback(callback_url, callback_secret, payload)
        except Exception as exc:  # noqa: BLE001
            print(f"[FrameGate] {exc}")
            return 2
        # Delivered: the gate has the verdict (or the error). The VM wrapper treats 0 as "reported".
        return 0
    if not local_out:
        print("[FrameGate] No CALLBACK_URL / FRAMEGATE_OUT_DIR provided; results only printed above.")
    return exit_code


if __name__ == "__main__":
    sys.exit(main())
