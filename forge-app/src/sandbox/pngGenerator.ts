import { deflateSync } from 'node:zlib';

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc = CRC_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

/**
 * Generates a genuine binary RGB PNG image in pure Node.js (zero native dependencies)
 * representing a rendered scene + FPS telemetry bar chart so Sandbox runs also upload
 * real visual PNG attachments to Jira issues.
 */
export function renderTelemetrySnapshotPng(params: {
  isRegression: boolean;
  fpsSeries: number[];
  width?: number;
  height?: number;
}): Buffer {
  const width = params.width || 640;
  const height = params.height || 360;
  const rowStride = 1 + width * 3;
  const raw = Buffer.alloc(rowStride * height);

  const series = params.fpsSeries.length > 0 ? params.fpsSeries : [60, 62, 61, 60];
  const barAreaTop = Math.floor(height * 0.62);
  const barAreaBottom = height - 24;

  for (let y = 0; y < height; y++) {
    const rowOffset = y * rowStride;
    raw[rowOffset] = 0; // PNG filter type 0 (None)
    const yf = y / height;

    for (let x = 0; x < width; x++) {
      const xf = x / width;
      let r = 14;
      let g = 23;
      let b = 42;

      if (y < barAreaTop) {
        // Upper viewport: stylized 3D horizon + water reflection + shader status tint
        const horizon = 0.34;
        if (yf < horizon) {
          // Night sky gradient
          r = Math.round(12 + (1 - yf / horizon) * 18);
          g = Math.round(24 + (1 - yf / horizon) * 38);
          b = Math.round(52 + (1 - yf / horizon) * 64);
        } else {
          // Water shader surface with wave bands
          const wave = Math.sin(xf * 28 + yf * 42) * 0.5 + 0.5;
          if (params.isRegression && xf > 0.35 && xf < 0.78 && yf > 0.38 && yf < 0.56) {
            // Magenta / NaN broken shader region in build-141
            r = Math.round(210 + wave * 40);
            g = Math.round(28 + wave * 20);
            b = Math.round(185 + wave * 55);
          } else {
            r = Math.round(14 + wave * 18);
            g = Math.round(58 + wave * 46);
            b = Math.round(92 + wave * 68);
          }
        }
      } else if (y >= barAreaTop + 8 && y <= barAreaBottom && x >= 24 && x <= width - 24) {
        // Lower HUD: FPS telemetry bars + 60 FPS SLA reference line
        const innerW = width - 48;
        const barIdx = Math.min(
          series.length - 1,
          Math.floor(((x - 24) / innerW) * series.length)
        );
        const fps = series[barIdx];
        const norm = Math.min(1, Math.max(0.05, fps / 100));
        const barTop = barAreaBottom - Math.floor(norm * (barAreaBottom - (barAreaTop + 12)));
        const slaLineY = barAreaBottom - Math.floor(0.6 * (barAreaBottom - (barAreaTop + 12)));

        if (Math.abs(y - slaLineY) <= 1) {
          r = 250;
          g = 204;
          b = 21;
        } else if (y >= barTop && (x - 24) % Math.max(4, Math.floor(innerW / series.length)) > 2) {
          if (params.isRegression || fps < 55) {
            r = 239;
            g = 68;
            b = 68;
          } else {
            r = 16;
            g = 185;
            b = 129;
          }
        } else {
          r = 19;
          g = 29;
          b = 49;
        }
      }

      const px = rowOffset + 1 + x * 3;
      raw[px] = r;
      raw[px + 1] = g;
      raw[px + 2] = b;
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // 8-bit depth
  ihdr[9] = 2; // RGB color type
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const compressed = deflateSync(raw, { level: 6 });
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

  return Buffer.concat([
    signature,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', compressed),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}
