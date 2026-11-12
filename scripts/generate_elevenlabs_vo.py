#!/usr/bin/env python3
"""Quick 3-point calibration between Charlie's natural Aussie base and neutral international English on eleven_v3."""

import json
import os
import sys
import time
import urllib.request

API_KEY = os.environ.get("ELEVENLABS_API_KEY", "").strip()
OUT_DIR = sys.argv[1] if len(sys.argv) > 1 else "tts-artifacts"
os.makedirs(OUT_DIR, exist_ok=True)

VOICE_CHARLIE = "IKne3meq5aSn9XLyUdCD"
SAMPLE = (
    "Has this ever happened to you?! Your pull request is green, CI unit tests pass, and BAM! "
    "Introducing FrameGate — built right inside Jira, Confluence, Bitbucket, and Rovo for just 1.1 cents a run!"
)

TESTS = [
    (
        "mid_1_neutral_intl.mp3",
        {"stability": 0.5, "similarity_boost": 0.65},
        "[upbeat TV commercial host, neutral international accent] " + SAMPLE,
    ),
    (
        "mid_2_mild_sydney_intl.mp3",
        {"stability": 0.5, "similarity_boost": 0.70},
        "[energetic TV commercial presenter, mild cultivated Australian accent, crisp international diction] " + SAMPLE,
    ),
    (
        "mid_3_charlie_v3_no_accent_tag.mp3",
        {"stability": 0.5, "similarity_boost": 0.45},
        "[upbeat, enthusiastic TV commercial host] " + SAMPLE,
    ),
]

for fn, settings, txt in TESTS:
    url = f"https://api.elevenlabs.io/v1/text-to-speech/{VOICE_CHARLIE}?output_format=mp3_44100_192"
    req = urllib.request.Request(
        url,
        data=json.dumps({"text": txt, "model_id": "eleven_v3", "voice_settings": settings}).encode("utf-8"),
        headers={"xi-api-key": API_KEY, "Content-Type": "application/json", "Accept": "audio/mpeg"},
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=60) as resp:
        b = resp.read()
    with open(os.path.join(OUT_DIR, fn), "wb") as f:
        f.write(b)
    print(f"  [OK] {fn} ({len(b)/1024:.1f} KB)")
    time.sleep(0.2)
