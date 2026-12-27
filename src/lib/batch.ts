import { isActive, isTerminal, type Job, type OutputSettings } from "./types";

export function folderOutput(output: OutputSettings, folder?: string): OutputSettings {
  return output.dir === "custom" && output.preserveFolders && folder ? { ...output, relativeDir: folder } : output;
}

export const isAudioJob = ({ spec }: Job) =>
  spec.kind === "audio" || (spec.kind === "extract" && !!spec.audioWorkspace);

export function comparable({ source, spec }: Job) {
  if (spec.kind === "convert") return !spec.settings.trim;
  return spec.kind === "audio" && !!source && !source.video && source.audioTracks === 1 && !source.subtitleTracks;
}

/** Equal weight per task, including verification. Retained history contributes
 * to totals, never to the speed estimate for a new batch. */
export function batchStats(jobs: Job[], paused = false) {
  const batch = jobs.find(j => isActive(j.state))?.createdAt;
  const active: Job[] = [];
  let finished = 0, progress = 0, waiting = 0, samples = 0, elapsed = 0;
  let saved: number | null = null;
  let unknown = paused;
  for (const job of jobs) {
    if (isTerminal(job.state)) {
      finished++;
      if (!job.verify?.ok || (job.state !== "done" && job.state !== "skipped")) continue;
      if (batch != null && job.createdAt === batch && job.elapsedMs > 0) {
        elapsed += job.elapsedMs / 1000;
        samples++;
      }
      if (job.state === "done" && job.source?.size && job.outputSize != null && comparable(job)) {
        saved = (saved ?? 0) + job.source.size - job.outputSize;
      }
    } else if (isActive(job.state)) {
      progress += job.progress;
      active.push(job);
    } else if (job.state === "waiting") waiting++;
    else unknown = true;
  }
  // Short tracks can finish before the first reliable encoder speed reading.
  const lanes: number[] = [];
  let full = 0;
  for (const job of active) {
    const left = 1 - job.progress;
    const eta = job.stats.etaSecs ?? (samples && job.createdAt === batch ? elapsed / samples * left : null);
    if (eta == null || left <= 0) { unknown = true; break; }
    lanes.push(eta);
    full += eta / left;
  }
  // The scheduler runs at most a handful of workers. Assign waiting jobs to
  // the first available worker, as an estimate for similarly sized inputs.
  let eta = null;
  if (!unknown && lanes.length) {
    for (let i = 0; i < waiting; i++) lanes[lanes.indexOf(Math.min(...lanes))] += full / lanes.length;
    eta = Math.max(...lanes);
  }
  return { finished, fraction: (finished + progress) / (jobs.length || 1), saved, eta };
}
