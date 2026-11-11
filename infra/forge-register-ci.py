#!/usr/bin/env python3
"""
Non-interactive Forge app registration helper for CI (GitHub Actions).
If the user's Atlassian account does not yet have a Forge Developer Space,
@forge/cli prompts interactively via Inquirer (requiring a real TTY).
This script either reuses an existing Developer Space ID or drives the
one-time Developer Space creation prompt inside a Linux pseudo-TTY.
"""

import json
import os
import pty
import select
import subprocess
import sys
import time


def find_existing_dev_space_id() -> str:
    try:
        proc = subprocess.run(
            ["forge", "developer-spaces", "list", "--json"],
            capture_output=True,
            text=True,
            timeout=30,
        )
        raw = proc.stdout or ""
        idx = raw.find("[")
        if idx >= 0:
            arr = json.loads(raw[idx:])
            if isinstance(arr, list) and arr and isinstance(arr[0], dict):
                return str(arr[0].get("id") or "")
    except Exception as exc:
        print(f"[forge-register-ci] Could not query existing dev spaces: {exc}", flush=True)
    return ""


def run_in_pty(cmd: list[str], dev_space_name: str) -> int:
    pid, master_fd = pty.fork()
    if pid == 0:
        env = dict(os.environ)
        env["TERM"] = "xterm-256color"
        env.pop("CI", None)
        os.execvpe(cmd[0], cmd, env)

    buffer = ""
    sent_space_name = False
    sent_select_enter = False

    try:
        while True:
            rlist, _, _ = select.select([master_fd], [], [], 0.25)
            if master_fd in rlist:
                try:
                    chunk = os.read(master_fd, 4096)
                except OSError:
                    break
                if not chunk:
                    break
                text = chunk.decode("utf-8", errors="replace")
                sys.stdout.write(text)
                sys.stdout.flush()
                buffer = (buffer + text)[-4000:]

                if (
                    not sent_space_name
                    and (
                        "Enter a name for your Developer Space" in buffer
                        or "Name your Developer Space" in buffer
                    )
                    and ":" in buffer
                ):
                    time.sleep(0.3)
                    os.write(master_fd, (dev_space_name + "\r").encode("utf-8"))
                    sent_space_name = True
                    buffer = ""
                elif (
                    not sent_select_enter
                    and "Select or create a Developer Space" in buffer
                ):
                    time.sleep(0.3)
                    os.write(master_fd, b"\r")
                    sent_select_enter = True
                    buffer = ""
    finally:
        try:
            os.close(master_fd)
        except OSError:
            pass

    _, status = os.waitpid(pid, 0)
    return os.waitstatus_to_exitcode(status)


def main() -> int:
    app_name = sys.argv[1] if len(sys.argv) > 1 else "FrameGate Agentic GPU"
    dev_space_name = os.environ.get("FORGE_DEV_SPACE_NAME", "FrameGateDevSpace")

    space_id = find_existing_dev_space_id()
    if space_id:
        print(f"[forge-register-ci] Using existing Developer Space ID: {space_id}", flush=True)
        res = subprocess.run(
            [
                "forge",
                "register",
                "--personal",
                "--developer-space-id",
                space_id,
                "--accept-terms",
                app_name,
            ]
        )
        return res.returncode

    print(
        f"[forge-register-ci] No Developer Space found yet; creating '{dev_space_name}' via PTY and registering '{app_name}'...",
        flush=True,
    )
    code = run_in_pty(
        ["forge", "register", "--personal", "--accept-terms", app_name],
        dev_space_name=dev_space_name,
    )
    return code


if __name__ == "__main__":
    sys.exit(main())
