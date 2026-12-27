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
  let finished = 0, progress = 0, waiting = 0, full = 0;
  let saved: number | null = null;
  let unknown = paused;
  const lanes: number[] = [];
  for (const job of jobs) {
    if (isTerminal(job.state)) {
      finished++;
      if (job.state === "done" && job.verify?.ok && job.source?.size && job.outputSize != null && comparable(job)) {
        saved = (saved ?? 0) + job.source.size - job.outputSize;
      }
    } else if (isActive(job.state)) {
      progress += job.progress;
      const eta = job.stats.etaSecs;
      if (eta == null || job.progress >= 1) unknown = true;
      else {
        lanes.push(eta);
        full += eta / (1 - job.progress);
      }
    } else if (job.state === "waiting") waiting++;
    else unknown = true;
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
