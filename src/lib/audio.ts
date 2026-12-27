import type { AudioFileCodec, AudioStream } from "./types";

export const audioFormats = {
  aac: { label: "AAC · M4A", encoder: "aac", lossless: false },
  mp3: { label: "MP3", encoder: "libmp3lame", lossless: false },
  opus: { label: "Opus", encoder: "libopus", lossless: false },
  flac: { label: "FLAC", encoder: "flac", lossless: true },
  alac: { label: "ALAC · M4A", encoder: "alac", lossless: true },
  wavpack: { label: "WavPack", encoder: "wavpack", lossless: true },
} as const;

export const audioCodecs = Object.keys(audioFormats) as AudioFileCodec[];

// The planner also enforces these restrictions for restored and retried tasks.
export function audioIssue(track: AudioStream, codec: AudioFileCodec) {
  if (!audioFormats[codec].lossless) return null;
  const fmt = track.sampleFmt?.replace(/p$/, "");
  const bits = track.bitsPerSample ?? 0;
  if (fmt === "dbl" || fmt === "s64" || bits > 32) return "err.audioPrecisionUnsupported";
  if (codec !== "wavpack" && (fmt === "flt" || bits > 24 || track.channels > 8)) return "err.audioNeedsWavPack";
  return null;
}
