#!/usr/bin/env python3
"""Generates all studio ElevenLabs TTS voiceover clips for FrameGate's TV Commercial
(10 segments) with a charismatic, slightly Australian studio accent (Charlie, IKne3meq5aSn9XLyUdCD —
an homage to Atlassian's Sydney roots!).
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

# Curated ElevenLabs Premade Voices (verified active on ElevenLabs /v1/voices)
# Charlie: Deep, Confident, Energetic — modern subtle Australian accent!
VOICE_AUSSIE_CHARLIE = "IKne3meq5aSn9XLyUdCD"
# Alice: Clear, Confident Commonwealth Broadcast Presenter (fallback if no female AU voice on account)
VOICE_COHOST_ALICE = "Xb7hH8MSUJpSbSDYk0k2"


def discover_voices():
    """Fetches /v1/voices metadata to log available Australian/Commonwealth voices and verify Charlie."""
    url = "https://api.elevenlabs.io/v1/voices"
    req = urllib.request.Request(
        url,
        headers={"xi-api-key": API_KEY, "Accept": "application/json"},
        method="GET",
    )
    female_au_id = None
    try:
        with urllib.request.urlopen(req, timeout=30) as resp:
            data = json.loads(resp.read().decode("utf-8"))
        voices = data.get("voices", [])
        summary = []
        for v in voices:
            labels = v.get("labels") or {}
            accent = str(labels.get("accent", "")).lower()
            gender = str(labels.get("gender", "")).lower()
            entry = {
                "name": v.get("name"),
                "voice_id": v.get("voice_id"),
                "category": v.get("category"),
                "accent": accent,
                "gender": gender,
                "description": labels.get("description", ""),
                "use_case": labels.get("use_case", ""),
            }
            summary.append(entry)
            if "australian" in accent:
                print(f"  [AU VOICE] {entry['name']} ({entry['voice_id']}) - {gender} - {entry['description']}")
                if gender == "female" and not female_au_id:
                    female_au_id = entry["voice_id"]
        with open(os.path.join(OUT_DIR, "voices_catalog.json"), "w", encoding="utf-8") as f:
            json.dump(summary, f, indent=2)
    except Exception as exc:
        print(f"  [WARN] Voice discovery skipped: {exc}")
    return female_au_id or VOICE_COHOST_ALICE


def build_clips(cohost_voice_id: str):
    # High similarity_boost (0.86) + balanced style (0.58-0.68) preserves Charlie's natural,
    # slightly Australian inflection while keeping punchy TV commercial energy!
    return [
        (
            "tv_seg_00_bw_fail.mp3",
            VOICE_AUSSIE_CHARLIE,
            "eleven_multilingual_v2",
            0.36,
            0.86,
            0.68,
            1.07,
            "Has this EVER happened to you?! Your pull request is green, CI unit tests pass, "
            "and BAM! Production shaders explode, frame rates tank, and idle cloud GPUs burn "
            "thousands of dollars while you sleep! Stop the madness!",
        ),
        (
            "tv_seg_01_hero_intro.mp3",
            VOICE_AUSSIE_CHARLIE,
            "eleven_multilingual_v2",
            0.38,
            0.86,
            0.66,
            1.07,
            "Introducing FrameGate! The revolutionary agentic cloud GPU verifier built right "
            "inside Jira, Confluence, Bitbucket, and Rovo! Ephemeral Spot NVIDIA L4 power "
            "for just 1.1 cents a run!",
        ),
        (
            "tv_seg_02_confluence.mp3",
            VOICE_AUSSIE_CHARLIE,
            "eleven_multilingual_v2",
            0.40,
            0.86,
            0.60,
            1.06,
            "Forget messy spreadsheets! FrameGate reads your team's living Confluence SLA table "
            "automatically — 60 frames per second, VRAM ceilings, and tail latency — zero copy-pasted configs!",
        ),
        (
            "tv_seg_03_jira_heatmap.mp3",
            VOICE_AUSSIE_CHARLIE,
            "eleven_multilingual_v2",
            0.40,
            0.86,
            0.62,
            1.07,
            "Type one plain-English prompt in Jira and watch the magic! FrameGate boots a Spot GPU "
            "in seconds, isolates 32 percent corrupted pixels on a live Delta Heatmap with a "
            "2.4x loupe, pins defect sub-tasks in one click, and blocks broken Jira issues "
            "cold — until your fix hits 78 FPS!",
        ),
        (
            "tv_seg_04_wait_more_sim.mp3",
            VOICE_AUSSIE_CHARLIE,
            "eleven_multilingual_v2",
            0.36,
            0.86,
            0.68,
            1.07,
            "But wait — there's MORE! Switch to sleek Dark Mode, type your prompt in English or even "
            "Polish, and scrub live Retina LiDAR video frame by frame to catch a 29-millisecond "
            "robotics stall in seconds!",
        ),
        (
            "tv_seg_05a_cohost_question.mp3",
            cohost_voice_id,
            "eleven_multilingual_v2",
            0.38,
            0.85,
            0.65,
            1.06,
            "Hold on! What about AI inference kernels and Bitbucket pull requests?!",
        ),
        (
            "tv_seg_05b_cuda_rovo.mp3",
            VOICE_AUSSIE_CHARLIE,
            "eleven_multilingual_v2",
            0.38,
            0.86,
            0.64,
            1.07,
            "FrameGate does it ALL! Profile CUDA and vLLM tail latency with Nsight hardware gauges, "
            "unlock Bitbucket merge checks automatically, and ask the FrameGate Rovo agent over MCP before you ship!",
        ),
        (
            "tv_seg_06_finops_bonus.mp3",
            VOICE_AUSSIE_CHARLIE,
            "eleven_multilingual_v2",
            0.38,
            0.86,
            0.64,
            1.07,
            "Deploy right now and get our Bring Your Own Cloud FinOps suite and framegate-dot-yaml "
            "policy builder — zero percent markup, hard budget caps, and hypervisor auto-delete so "
            "zombie VMs NEVER exist!",
        ),
        (
            "tv_seg_07a_call_now.mp3",
            VOICE_AUSSIE_CHARLIE,
            "eleven_multilingual_v2",
            0.38,
            0.86,
            0.68,
            1.06,
            "Call 1-800-SPOT-GPU, or install FrameGate on Atlassian Forge today! "
            "Build with context. Ship with GPU confidence!",
        ),
        (
            "tv_seg_07b_legal_fast.mp3",
            VOICE_AUSSIE_CHARLIE,
            "eleven_multilingual_v2",
            0.58,
            0.86,
            0.18,
            1.18,  # Combined with ffmpeg atempo=1.48 during mastering for crisp TV legal speed-read!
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
            if (e.code in (400, 403) and "output_format" in err_body) or "192" in url:
                url = f"https://api.elevenlabs.io/v1/text-to-speech/{voice_id}?output_format=mp3_44100_128"
                print(f"  [RETRY with mp3_44100_128] {filename}: HTTP {e.code}")
                continue
            print(f"  [ERR attempt {attempt+1}] {filename}: HTTP {e.code} -> {err_body}", file=sys.stderr)
            if attempt == 2:
                raise
            time.sleep(2.0)


def main():
    print("Inspecting ElevenLabs voice catalog...")
    cohost_voice_id = discover_voices()
    clips = build_clips(cohost_voice_id)
    print(f"Generating {len(clips)} Australian-inflected ElevenLabs studio clips into {OUT_DIR}...")
    manifest = []
    for item in clips:
        filename, voice_id, model_id, stab, sim, style, speed, text = item
        generate_mp3(filename, voice_id, model_id, stab, sim, style, speed, text)
        manifest.append({"filename": filename, "voice_id": voice_id, "text": text})
        time.sleep(0.25)

    with open(os.path.join(OUT_DIR, "manifest.json"), "w", encoding="utf-8") as f:
        json.dump(manifest, f, indent=2)
    print("All ElevenLabs studio clips synthesized successfully!")


if __name__ == "__main__":
    main()
