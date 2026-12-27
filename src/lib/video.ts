import { t } from "./i18n";
import type { JobSettings, VideoStream } from "./types";

export const LEVELS = { high: 25, balanced: 50, small: 75 } as const;

export function canSuggest(s: JobSettings, video?: VideoStream) {
  const { transforms: f, mode, rate } = s.video;
  return video?.hdr === "sdr" && mode === "lossy" && !f.rife && !f.crop && !f.rotate && !f.fps &&
    s.subtitles.mode !== "burn" && (rate.kind === "level" || rate.kind === "native");
}

export function savingsEligible(s: JobSettings) {
  return s.video.mode === "lossy" && !s.video.transforms.rife && !s.trim;
}

export function minimumSavings(s: JobSettings): number | null {
  return savingsEligible(s) ? s.video.minSavings : null;
}

export function qualityPreset(s: JobSettings): string {
  return s.video.rate.kind === "level" ? presetForLevel(s.video.level) : "custom";
}

export function presetForLevel(level: number): string {
  const hit = Object.entries(LEVELS).find(([, v]) => v === level);
  return hit ? hit[0] : "custom";
}

export function qualityText(q: string, encoder: string | null) {
  const [k, v] = q.split(":");
  const enc = encoder ? `${encoder.replace(/^lib/, "")} ` : "";
  if (k === "bitrate") return `${v} kbps`;
  if (k === "size") return t("job.targetSize", { n: v });
  if (k === "lossless" || k === "copy") return k;
  const label = { crf: "CRF", cq: "CQ", q: "q:v", icq: "ICQ", qp: "QP" }[k] ?? k;
  return `${enc}${label} ${v}`;
}
