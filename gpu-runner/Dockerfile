FROM nvidia/vulkan:1.3-470

ENV DEBIAN_FRONTEND=noninteractive \
    GODOT_VERSION=4.3-stable

RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates \
    curl \
    python3 \
    unzip \
    xvfb \
    libxcursor1 \
    libxinerama1 \
    libxrandr2 \
    libxi6 \
    libasound2 \
    && rm -rf /var/lib/apt/lists/*

# Install Godot 4 Linux binary for headless GPU Vulkan benchmarking
RUN curl -fsSL -o /tmp/godot.zip \
    "https://github.com/godotengine/godot/releases/download/${GODOT_VERSION}/Godot_v${GODOT_VERSION}_linux.x86_64.zip" \
    && unzip /tmp/godot.zip -d /usr/local/bin/ \
    && mv /usr/local/bin/Godot_v${GODOT_VERSION}_linux.x86_64 /usr/local/bin/godot4 \
    && chmod +x /usr/local/bin/godot4 \
    && rm -f /tmp/godot.zip

WORKDIR /app
COPY runner.py /app/runner.py

ENTRYPOINT ["python3", "/app/runner.py"]
