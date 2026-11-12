#!/usr/bin/env python3
"""Auditions 4 subtle trans-Pacific / lightly-Australian pitchman configurations in ElevenLabs
so we can pick the exact ~25% Aussie sweet spot (not too thick!) before synthesizing all beats."""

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

VOICE_LIAM = "TX3LPaxmHKxFdv7VOQHJ"     # American energetic pitchman
VOICE_CHRIS = "iP95p4xoKVk53GoZ742B"    # American charming presenter
VOICE_CHARLIE = "IKne3meq5aSn9XLyUdCD"  # Australian voice (will test heavily softened!)

SAMPLE_TEXT = (
    "Has this ever happened to you?! Your pull request is green, CI unit tests pass, and BAM! "
    "Introducing FrameGate — built right inside Jira, Confluence, Bitbucket, and Rovo for just 1.1 cents a run!"
)

CANDIDATES = [
    (
        "cand_1_liam_v3_subtle_hint.mp3",
        VOICE_LIAM,
        "eleven_v3",
        {"stability": 0.5, "similarity_boost": 0.75},
        "[upbeat TV commercial host, speaking with a slight, subtle mid-Pacific Australian hint] " + SAMPLE_TEXT,
    ),
    (
        "cand_2_liam_v3_light_au.mp3",
        VOICE_LIAM,
        "eleven_v3",
        {"stability": 0.5, "similarity_boost": 0.65},
        "[energetic commercial pitchman, light Australian accent] " + SAMPLE_TEXT,
    ),
    (
        "cand_3_charlie_turbo_softened.mp3",
        VOICE_CHARLIE,
        "eleven_turbo_v2_5",
        {"stability": 0.52, "similarity_boost": 0.10, "style": 0.0, "use_speaker_boost": False, "speed": 1.07},
        SAMPLE_TEXT,
    ),
    (
        "cand_4_charlie_v3_americanized.mp3",
        VOICE_CHARLIE,
        "eleven_v3",
        {"stability": 0.5, "similarity_boost": 0.35},
        "[energetic American TV commercial pitchman, crisp international accent] " + SAMPLE_TEXT,
    ),
    (
        "cand_5_chris_v3_light_au.mp3",
        VOICE_CHRIS,
        "eleven_v3",
        {"stability": 0.5, "similarity_boost": 0.65},
        "[enthusiastic TV commercial host, light Australian accent] " + SAMPLE_TEXT,
    ),
]


def synth(filename, voice_id, model_id, settings, text):
    url = f"https://api.elevenlabs.io/v1/text-to-speech/{voice_id}?output_format=mp3_44100_192"
    payload = {"text": text, "model_id": model_id, "voice_settings": settings}
    data = json.dumps(payload).encode("utf-8")
    for attempt in range(2):
        req = urllib.request.Request(
            url,
            data=data,
            headers={"xi-api-key": API_KEY, "Content-Type": "application/json", "Accept": "audio/mpeg"},
            method="POST",
        )
        try:
            with urllib.request.urlopen(req, timeout=60) as resp:
                b = resp.read()
            with open(os.path.join(OUT_DIR, filename), "wb") as f:
                f.write(b)
            print(f"  [OK] {filename} ({len(b)/1024:.1f} KB)")
            return
        except urllib.error.HTTPError as e:
            body = e.read().decode("utf-8", errors="replace")
            print(f"  [WARN] {filename} HTTP {e.code}: {body}")
            if "192" in url:
                url = f"https://api.elevenlabs.io/v1/text-to-speech/{voice_id}?output_format=mp3_44100_128"
                continue


def main():
    # Also search ElevenLabs shared Voice Library for "subtle australian" / "mid-pacific" / "international australian"
    try:
        q_url = "https://api.elevenlabs.io/v1/shared-voices?accent=australian&gender=male&use_cases=advertisement&page_size=15"
        req = urllib.request.Request(q_url, headers={"xi-api-key": API_KEY, "Accept": "application/json"})
        with urllib.request.urlopen(req, timeout=20) as resp:
            sv = json.loads(resp.read().decode("utf-8")).get("voices", [])
        with open(os.path.join(OUT_DIR, "shared_au_voices.json"), "w", encoding="utf-8") as f:
            json.dump(
                [
                    {
                        "name": v.get("name"),
                        "voice_id": v.get("voice_id"),
                        "public_owner_id": v.get("public_owner_id"),
                        "description": v.get("description"),
                        "free_users_allowed": v.get("free_users_allowed"),
                    }
                    for v in sv
                ],
                f,
                indent=2,
            )
        print(f"Found {len(sv)} shared AU ad voices.")
    except Exception as exc:
        print(f"Shared voices lookup skipped: {exc}")

    for fn, vid, mid, st, txt in CANDIDATES:
        synth(fn, vid, mid, st, txt)
        time.sleep(0.2)


if __name__ == "__main__":
    main()
