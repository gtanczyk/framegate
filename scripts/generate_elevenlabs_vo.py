#!/usr/bin/env python3
"""Generates all 10 studio ElevenLabs TTS voiceover clips for FrameGate's American TV Commercial:
- Lead Pitchman (Beats 0-4, 5B, 6): Charlie (IKne3meq5aSn9XLyUdCD) on eleven_v3 with
  similarity_boost=0.45 + '[energetic American TV commercial pitchman, crisp mid-Pacific accent]'
  -> delivers an authentic ~25-30% subtle trans-Pacific Australian inflection ("Hugh Jackman in a US TV ad")
  without heavy broad-Australian vowels!
- Studio Co-Host (Beat 5A): Sarah (EXAVITQu4vr4xnSDxMaL, American TV presenter)
- Booming Closer & Fast Legal Announcer (Beats 7A & 7B): Bill (pqHfZKP75CvOlQylNhV4, classic US DRTV announcer)"""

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

VOICE_CHARLIE_SUBTLE_AU = "IKne3meq5aSn9XLyUdCD"  # Base Aussie voice blended via eleven_v3 into crisp mid-Pacific!
VOICE_COHOST_SARAH = "EXAVITQu4vr4xnSDxMaL"       # American TV studio co-host
VOICE_CLOSER_BILL = "pqHfZKP75CvOlQylNhV4"        # Classic booming American 1-800 closer & legal announcer

TAG_PITCHMAN = "[energetic American TV commercial pitchman, crisp mid-Pacific accent] "

CLIPS = [
    (
        "tv_seg_00_bw_fail.mp3",
        VOICE_CHARLIE_SUBTLE_AU,
        "eleven_v3",
        {"stability": 0.5, "similarity_boost": 0.45},
        TAG_PITCHMAN
        + "Has this ever happened to you?! Your pull request is green, CI unit tests pass, "
        "and BAM! Production shaders explode, frame rates tank, and idle cloud GPUs burn "
        "thousands of dollars while you sleep! Stop the madness!",
    ),
    (
        "tv_seg_01_hero_intro.mp3",
        VOICE_CHARLIE_SUBTLE_AU,
        "eleven_v3",
        {"stability": 0.5, "similarity_boost": 0.45},
        TAG_PITCHMAN
        + "Introducing FrameGate! The revolutionary agentic cloud GPU verifier built right "
        "inside Jira, Confluence, Bitbucket, and Rovo! Ephemeral Spot NVIDIA L4 power "
        "for just 1.1 cents a run!",
    ),
    (
        "tv_seg_02_confluence.mp3",
        VOICE_CHARLIE_SUBTLE_AU,
        "eleven_v3",
        {"stability": 0.5, "similarity_boost": 0.45},
        TAG_PITCHMAN
        + "Forget messy spreadsheets! FrameGate reads your team's living Confluence SLA table "
        "automatically — 60 frames per second, VRAM ceilings, and tail latency — zero copy-pasted configs!",
    ),
    (
        "tv_seg_03_jira_heatmap.mp3",
        VOICE_CHARLIE_SUBTLE_AU,
        "eleven_v3",
        {"stability": 0.5, "similarity_boost": 0.45},
        TAG_PITCHMAN
        + "Type one plain-English prompt in Jira and watch the magic! FrameGate boots a Spot GPU "
        "in seconds, isolates 32 percent corrupted pixels on a live Delta Heatmap with a "
        "2.4x loupe, pins defect sub-tasks in one click, and blocks broken Jira issues "
        "cold — until your fix hits 78 FPS!",
    ),
    (
        "tv_seg_04_wait_more_sim.mp3",
        VOICE_CHARLIE_SUBTLE_AU,
        "eleven_v3",
        {"stability": 0.5, "similarity_boost": 0.45},
        TAG_PITCHMAN
        + "But wait — there's more! Switch to sleek Dark Mode, type your prompt in English or even "
        "Polish, and scrub live Retina LiDAR video frame by frame to catch a 29-millisecond "
        "robotics stall in seconds!",
    ),
    (
        "tv_seg_05a_cohost_question.mp3",
        VOICE_COHOST_SARAH,
        "eleven_multilingual_v2",
        {"stability": 0.36, "similarity_boost": 0.85, "style": 0.72, "use_speaker_boost": True, "speed": 1.06},
        "Hold on! What about AI inference kernels and Bitbucket pull requests?!",
    ),
    (
        "tv_seg_05b_cuda_rovo.mp3",
        VOICE_CHARLIE_SUBTLE_AU,
        "eleven_v3",
        {"stability": 0.5, "similarity_boost": 0.45},
        TAG_PITCHMAN
        + "FrameGate does it all! Profile CUDA and vLLM tail latency with Nsight hardware gauges, "
        "unlock Bitbucket merge checks automatically, and ask the FrameGate Rovo agent over MCP before you ship!",
    ),
    (
        "tv_seg_06_finops_bonus.mp3",
        VOICE_CHARLIE_SUBTLE_AU,
        "eleven_v3",
        {"stability": 0.5, "similarity_boost": 0.45},
        TAG_PITCHMAN
        + "Deploy right now and get our Bring Your Own Cloud FinOps suite and framegate-dot-yaml "
        "policy builder — zero percent markup, hard budget caps, and hypervisor auto-delete so "
        "zombie VMs never exist!",
    ),
    (
        "tv_seg_07a_call_now.mp3",
        VOICE_CLOSER_BILL,
        "eleven_multilingual_v2",
        {"stability": 0.38, "similarity_boost": 0.85, "style": 0.75, "use_speaker_boost": True, "speed": 1.06},
        "Call 1-800-SPOT-GPU, or install FrameGate on Atlassian Forge today! "
        "Build with context. Ship with GPU confidence!",
    ),
    (
        "tv_seg_07b_legal_fast.mp3",
        VOICE_CLOSER_BILL,
        "eleven_multilingual_v2",
        {"stability": 0.55, "similarity_boost": 0.80, "style": 0.20, "use_speaker_boost": True, "speed": 1.20},
        "Offer valid across Jira, Confluence, Bitbucket, and Rovo. Spot L4 pricing averages "
        "1.1 cents per run in customer cloud; evaluation sandbox is zero dollars. "
        "Side effects may include shipping on Friday afternoon and ecstatic finance teams. Void where prohibited.",
    ),
]


def generate_mp3(filename, voice_id, model_id, settings, text):
    url = f"https://api.elevenlabs.io/v1/text-to-speech/{voice_id}?output_format=mp3_44100_192"
    payload = {
        "text": text,
        "model_id": model_id,
        "voice_settings": settings,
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
    print(f"Generating {len(CLIPS)} trans-Pacific subtly-Australian ElevenLabs clips into {OUT_DIR}...")
    manifest = []
    for filename, voice_id, model_id, settings, text in CLIPS:
        generate_mp3(filename, voice_id, model_id, settings, text)
        manifest.append({"filename": filename, "voice_id": voice_id, "model_id": model_id})
        time.sleep(0.25)

    with open(os.path.join(OUT_DIR, "manifest.json"), "w", encoding="utf-8") as f:
        json.dump(manifest, f, indent=2)
    print("All 10 subtle trans-Pacific commercial clips synthesized successfully!")


if __name__ == "__main__":
    main()
