#!/usr/bin/env python3
"""Generates all studio ElevenLabs TTS voiceover clips for FrameGate's American TV Commercial
(10 segments) and optionally the UX v3 Technical Keynote (8 chapters).
Intended to run in GitHub Actions with ELEVENLABS_API_KEY from repository secrets."""

import json
import os
import sys
import time
import urllib.error
import urllib.request

API_KEY = os.environ.get("ELEVENLABS_API_KEY", "").strip()
if not API_KEY:
    print("ERROR: ELEVENLABS_API_KEY environment variable is empty.", file=sys.stderr)
    sys.exit(1)

OUT_DIR = sys.argv[1] if len(sys.argv) > 1 else "tts-artifacts"
os.makedirs(OUT_DIR, exist_ok=True)

# Curated ElevenLabs American Studio Voices (verified via /v1/voices)
VOICE_PITCHMAN_BILL = "pqHfZKP75CvOlQylNhV4"     # Bill - Wise, Mature, Balanced (use_case: advertisement)
VOICE_ENERGETIC_LIAM = "TX3LPaxmHKxFdv7VOQHJ"    # Liam - Energetic American Pitchman
VOICE_COHOST_SARAH = "EXAVITQu4vr4xnSDxMaL"      # Sarah - Mature, Reassuring, Confident (use_case: entertainment_tv)
VOICE_KEYNOTE_BRIAN = "nPczCjzI2devNBz1zQrb"     # Brian - Deep, Resonant Studio Narrator

# Each entry: (filename, voice_id, model_id, stability, similarity_boost, style, speed, text)
CLIPS = [
    # =========================================================================
    # AMERICAN TV COMMERCIAL (10 BEATS) — High-Energy American Broadcast Pitchman!
    # =========================================================================
    (
        "tv_seg_00_bw_fail.mp3",
        VOICE_ENERGETIC_LIAM,
        "eleven_multilingual_v2",
        0.32,
        0.82,
        0.78,
        1.08,
        "Has this EVER happened to you?! Your pull request is green, CI unit tests pass, "
        "and BAM! Production shaders explode, frame rates tank, and idle cloud GPUs burn "
        "thousands of dollars while you sleep! Stop the madness!",
    ),
    (
        "tv_seg_01_hero_intro.mp3",
        VOICE_ENERGETIC_LIAM,
        "eleven_multilingual_v2",
        0.35,
        0.82,
        0.75,
        1.08,
        "Introducing FrameGate! The revolutionary agentic cloud GPU verifier built right "
        "inside Jira, Confluence, Bitbucket, and Rovo! Ephemeral Spot NVIDIA L4 power "
        "for just 1.1 cents a run!",
    ),
    (
        "tv_seg_02_confluence.mp3",
        VOICE_ENERGETIC_LIAM,
        "eleven_multilingual_v2",
        0.38,
        0.82,
        0.68,
        1.07,
        "Forget messy spreadsheets! FrameGate reads your team's living Confluence SLA table "
        "automatically — 60 frames per second, VRAM ceilings, and tail latency — zero copy-pasted configs!",
    ),
    (
        "tv_seg_03_jira_heatmap.mp3",
        VOICE_ENERGETIC_LIAM,
        "eleven_multilingual_v2",
        0.38,
        0.82,
        0.70,
        1.08,
        "Type one plain-English prompt in Jira and watch the magic! FrameGate boots a Spot GPU "
        "in seconds, isolates 32 percent corrupted pixels on a live Delta Heatmap with a "
        "2.4x loupe, pins defect sub-tasks in one click, and blocks broken Jira issues "
        "cold — until your fix hits 78 FPS!",
    ),
    (
        "tv_seg_04_wait_more_sim.mp3",
        VOICE_ENERGETIC_LIAM,
        "eleven_multilingual_v2",
        0.32,
        0.82,
        0.80,
        1.08,
        "But wait — there's MORE! Switch to sleek Dark Mode, type your prompt in English or even "
        "Polish, and scrub live Retina LiDAR video frame by frame to catch a 29-millisecond "
        "robotics stall in seconds!",
    ),
    (
        "tv_seg_05a_cohost_question.mp3",
        VOICE_COHOST_SARAH,
        "eleven_multilingual_v2",
        0.36,
        0.85,
        0.72,
        1.06,
        "Hold on! What about AI inference kernels and Bitbucket pull requests?!",
    ),
    (
        "tv_seg_05b_cuda_rovo.mp3",
        VOICE_ENERGETIC_LIAM,
        "eleven_multilingual_v2",
        0.36,
        0.82,
        0.72,
        1.08,
        "FrameGate does it ALL! Profile CUDA and vLLM tail latency with Nsight hardware gauges, "
        "unlock Bitbucket merge checks automatically, and ask the FrameGate Rovo agent over MCP before you ship!",
    ),
    (
        "tv_seg_06_finops_bonus.mp3",
        VOICE_ENERGETIC_LIAM,
        "eleven_multilingual_v2",
        0.36,
        0.82,
        0.72,
        1.08,
        "Deploy right now and get our Bring Your Own Cloud FinOps suite and framegate-dot-yaml "
        "policy builder — zero percent markup, hard budget caps, and hypervisor auto-delete so "
        "zombie VMs NEVER exist!",
    ),
    (
        "tv_seg_07a_call_now.mp3",
        VOICE_PITCHMAN_BILL,
        "eleven_multilingual_v2",
        0.38,
        0.85,
        0.75,
        1.06,
        "Call 1-800-SPOT-GPU, or install FrameGate on Atlassian Forge today! "
        "Build with context. Ship with GPU confidence!",
    ),
    (
        "tv_seg_07b_legal_fast.mp3",
        VOICE_PITCHMAN_BILL,
        "eleven_multilingual_v2",
        0.55,
        0.80,
        0.20,
        1.20,  # Will also apply crisp ffmpeg atempo=1.45 during mastering for authentic US TV speed-read!
        "Offer valid across Jira, Confluence, Bitbucket, and Rovo. Spot L4 pricing averages "
        "1.1 cents per run in customer cloud; evaluation sandbox is zero dollars. "
        "Side effects may include shipping on Friday afternoon and ecstatic finance teams. Void where prohibited.",
    ),
]


def generate_mp3(filename, voice_id, model_id, stability, sim_boost, style, speed, text):
    url = f"https://api.elevenlabs.io/v1/text-to-speech/{voice_id}?output_format=mp3_44100_192"
    payload = {
        "text": text,
        "model_id": model_id,
        "voice_settings": {
            "stability": stability,
            "similarity_boost": sim_boost,
            "style": style,
            "use_speaker_boost": True,
            "speed": speed,
        },
    }
    data = json.dumps(payload).encode("utf-8")

    for attempt in range(3):
        req = urllib.request.Request(
            url,
            data=data,
            headers={
                "xi-api-key": API_KEY,
                "Content-Type": "application/json",
                "Accept": "audio/mpeg",
            },
            method="POST",
        )
        try:
            with urllib.request.urlopen(req, timeout=60) as resp:
                audio_bytes = resp.read()
            out_path = os.path.join(OUT_DIR, filename)
            with open(out_path, "wb") as f:
                f.write(audio_bytes)
            print(f"  [OK] {filename} ({len(audio_bytes) / 1024:.1f} KB)")
            return
        except urllib.error.HTTPError as e:
            err_body = e.read().decode("utf-8", errors="replace")
            # Fallback if mp3_44100_192 requires higher tier -> use mp3_44100_128
            if e.code in (400, 403) and "output_format" in err_body or "192" in url:
                url = f"https://api.elevenlabs.io/v1/text-to-speech/{voice_id}?output_format=mp3_44100_128"
                print(f"  [RETRY with mp3_44100_128] {filename}: HTTP {e.code}")
                continue
            print(f"  [ERR attempt {attempt+1}] {filename}: HTTP {e.code} -> {err_body}", file=sys.stderr)
            if attempt == 2:
                raise
            time.sleep(2.0)


def main():
    print(f"Generating {len(CLIPS)} studio ElevenLabs clips into {OUT_DIR}...")
    manifest = []
    for item in CLIPS:
        filename, voice_id, model_id, stab, sim, style, speed, text = item
        generate_mp3(filename, voice_id, model_id, stab, sim, style, speed, text)
        manifest.append({"filename": filename, "voice_id": voice_id, "text": text})
        time.sleep(0.25)

    with open(os.path.join(OUT_DIR, "manifest.json"), "w", encoding="utf-8") as f:
        json.dump(manifest, f, indent=2)
    print("All ElevenLabs studio clips synthesized successfully!")


if __name__ == "__main__":
    main()
