import { spawnSync } from "node:child_process";
import { writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const RATE = 44100;

// Toaster ding: inharmonic partials with exponential decay, like a struck metal bell.
function toasterWav() {
  const samples = new Float32Array(Math.round(RATE * 0.5));
  const partials = [[1, 1, 5], [2.76, 0.3, 12], [5.4, 0.1, 20]];
  for (let i = 0; i < samples.length; i++) {
    const t = i / RATE;
    const env = Math.min(1, t / 0.003) * (0.5 + 0.5 * Math.cos((Math.PI * i) / samples.length));
    for (const [ratio, amp, decay] of partials) {
      samples[i] += Math.sin(2 * Math.PI * 1760 * ratio * t) * amp * Math.exp(-t * decay) * env * 0.7;
    }
  }
  const peak = samples.reduce((m, s) => Math.max(m, Math.abs(s)), 0);
  const buf = Buffer.alloc(44 + samples.length * 2);
  buf.write("RIFF", 0);
  buf.writeUInt32LE(36 + samples.length * 2, 4);
  buf.write("WAVEfmt ", 8);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(RATE, 24);
  buf.writeUInt32LE(RATE * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write("data", 36);
  buf.writeUInt32LE(samples.length * 2, 40);
  samples.forEach((s, i) => buf.writeInt16LE(Math.round((s / peak) * 0.8 * 32767), 44 + i * 2));
  return buf;
}

const players = {
  win32: (f) => [["powershell", ["-NoProfile", "-Command", `(New-Object Media.SoundPlayer '${f}').PlaySync()`]]],
  darwin: (f) => [["afplay", [f]]],
  linux: (f) => [["paplay", [f]], ["aplay", ["-q", f]], ["pw-play", [f]]],
};

// Never throws: a missing audio player must not fail a finished release.
export function ding() {
  const file = join(tmpdir(), `release-ding-${process.pid}.wav`);
  try {
    writeFileSync(file, toasterWav());
    for (const [cmd, args] of players[process.platform]?.(file) ?? []) {
      if (spawnSync(cmd, args, { stdio: "ignore", timeout: 5000 }).status === 0) return;
    }
    process.stdout.write("\x07");
  } catch {
    process.stdout.write("\x07");
  } finally {
    rmSync(file, { force: true });
  }
}

if (import.meta.main ?? process.argv[1]?.endsWith("ding.mjs")) ding();
