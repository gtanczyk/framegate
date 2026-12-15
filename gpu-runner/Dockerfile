FROM ubuntu:24.04

# NVIDIA_DRIVER_CAPABILITIES=all makes nvidia-container-toolkit mount the host's Vulkan/GL
# driver libraries into the container (docker run --gpus all).
ENV DEBIAN_FRONTEND=noninteractive \
    GODOT_VERSION=4.3-stable \
    NVIDIA_VISIBLE_DEVICES=all \
    NVIDIA_DRIVER_CAPABILITIES=all \
    PYTHONUNBUFFERED=1

# mesa-vulkan-drivers provides lavapipe (CPU Vulkan). It lets the image be smoke-tested
# without a GPU; Godot prefers the NVIDIA device when present, and the runner reports
# `softwareRendering` (which the gate blocks on) if it ever ends up on the CPU.
RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates \
    curl \
    ffmpeg \
    git \
    python3 \
    python3-numpy \
    python3-pil \
    python3-yaml \
    unzip \
    xauth \
    xvfb \
    xserver-xorg-core \
    libvulkan1 \
    mesa-vulkan-drivers \
    vulkan-tools \
    libfontconfig1 \
    libxcursor1 \
    libxinerama1 \
    libxrandr2 \
    libxi6 \
    libxkbcommon0 \
    libasound2t64 \
    libgl1 \
    && rm -rf /var/lib/apt/lists/*

# Vulkan ICD manifest for the NVIDIA driver, in case the container toolkit on the host does
# not mount its own. The library itself always comes from the host driver.
RUN mkdir -p /etc/vulkan/icd.d && printf '%s\n' \
    '{"file_format_version": "1.0.0", "ICD": {"library_path": "libGLX_nvidia.so.0", "api_version": "1.3.277"}}' \
    > /etc/vulkan/icd.d/nvidia_icd.json

# Godot 4 Linux binary (Vulkan Forward+ renderer)
RUN curl -fsSL -o /tmp/godot.zip \
    "https://github.com/godotengine/godot/releases/download/${GODOT_VERSION}/Godot_v${GODOT_VERSION}_linux.x86_64.zip" \
    && unzip /tmp/godot.zip -d /usr/local/bin/ \
    && mv /usr/local/bin/Godot_v${GODOT_VERSION}_linux.x86_64 /usr/local/bin/godot4 \
    && chmod +x /usr/local/bin/godot4 \
    && rm -f /tmp/godot.zip

# The project repository is cloned by root from arbitrary hosts / mounted paths.
RUN git config --system --add safe.directory '*'

WORKDIR /app
COPY runner.py /app/runner.py
COPY harness /app/harness
COPY sample-project /app/sample-project

ENTRYPOINT ["python3", "/app/runner.py"]
