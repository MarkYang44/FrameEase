import { folderOutput } from "./batch";
import { FLAC_LEVELS, type AudioFileCodec, type AudioStream, type AudioPrefs, type JobSpec, type OutputSettings, type ProbeEntry } from "./types";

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
  const bits = track.bitsPerSample || (fmt === "s32" ? 32 : 0);
  if (fmt === "dbl" || fmt === "s64" || bits > 32) return "err.audioPrecisionUnsupported";
  if (codec !== "wavpack" && (fmt === "flt" || bits > 24 || track.channels > 8)) return "err.audioNeedsWavPack";
  return null;
}

export type AudioRow = ProbeEntry & { track?: AudioStream; folder?: string };
export const rates = [64, 96, 128, 160, 192, 256, 320];

export function audioPrefs(raw: Record<string, unknown> | AudioPrefs = {}): AudioPrefs {
  const { mode, lossyCodec, losslessCodec, flacLevel, rate, customRate, folder, keepMetadata, preserveFolders, minSavings } = raw;
  const valid = (v: unknown, lossless: boolean): v is AudioFileCodec =>
    audioCodecs.some(c => c === v && audioFormats[c].lossless === lossless);
  return {
    mode: mode === "smart" || mode === "lossless" ? mode : "lossy",
    lossyCodec: valid(lossyCodec, false) ? lossyCodec : "aac",
    losslessCodec: valid(losslessCodec, true) ? losslessCodec : "flac",
    flacLevel: FLAC_LEVELS.find(n => n === flacLevel) ?? 8,
    rate: rates.find(n => n === rate) ?? 128,
    customRate: rates.find(n => n === customRate) ?? 192,
    folder: folder === null || (typeof folder === "string" && folder.trim()) ? folder : undefined,
    keepMetadata: typeof keepMetadata === "boolean" ? keepMetadata : undefined,
    preserveFolders: typeof preserveFolders === "boolean" ? preserveFolders : undefined,
    minSavings: typeof minSavings === "number" && Number.isInteger(minSavings) && minSavings >= 0 && minSavings < 100
      ? minSavings : minSavings === null ? null : undefined,
  };
}

export function audioOutput(defaults: OutputSettings, prefs: AudioPrefs): OutputSettings {
  const dir = prefs.folder === undefined ? (defaults.dir === "custom" ? defaults.customDir : null) : prefs.folder;
  return { ...defaults, dir: dir ? "custom" : "besideSource", customDir: dir, conflict: "rename",
    keepMetadata: prefs.keepMetadata ?? defaults.keepMetadata,
    preserveFolders: prefs.preserveFolders ?? defaults.preserveFolders };
}

export function recommend(track: AudioStream) {
  if (!/^(pcm_[suf]\d+|alac$|ape$|tta$|tak$|wmalossless$)/.test(track.codec) || audioIssue(track, "wavpack")) return "keep";
  return audioIssue(track, "flac") ? "wavpack" : "flac";
}

export function singleAudio({ info }: AudioRow) {
  return !!info && info.audio.length === 1 && !info.video?.some(v => !v.attachedPic) && !info.subtitles?.length;
}

export function audioCodec(p: AudioPrefs, track?: AudioStream) {
  if (p.mode === "smart" && track) return recommend(track);
  return p.mode === "lossy" ? p.lossyCodec : p.losslessCodec;
}

export function audioJob(row: AudioRow, p: AudioPrefs, dest: OutputSettings): Extract<JobSpec, { kind: "audio" | "extract" }> | null {
  if (!row.track) return null;
  const codec = audioCodec(p, row.track);
  const base = { input: row.path, streamIndex: row.track.index, output: folderOutput(dest, row.folder) };
  if (codec === "keep") return singleAudio(row) ? null : { ...base, kind: "extract", audioWorkspace: true };
  return {
    ...base, kind: "audio", codec,
    ...(p.mode === "lossy" && { bitrateKbps: p.rate }),
    ...(codec === "flac" && { flacLevel: p.flacLevel }),
    ...(singleAudio(row) && p.minSavings != null && { minSavings: p.minSavings }),
  };
}
