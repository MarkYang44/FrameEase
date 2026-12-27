//! Trial encodes ("试压"): encode a short segment with the job's exact settings
//! to show real size, speed and objective scores before committing to a batch.
//! A segment is a sample — results never predict the whole video exactly, and
//! PSNR/SSIM/VMAF never mean "lossless".

use crate::caps::Capabilities;
use crate::job::{Notice, PlanSummary};
use crate::media::{self, ff_path};
use crate::plan::{self, PlanEnv, PlanError};
use crate::process::{self, Outcome, RunOptions};
use crate::settings::{IncompatiblePolicy, RateControl, Speed, SubtitleMode, Trim, VideoCodec, VideoMode};
use crate::tools::FfmpegPaths;
use serde::Serialize;
use std::path::{Path, PathBuf};
use std::time::Instant;
use tokio_util::sync::CancellationToken;

#[derive(Debug, Clone)]
pub struct TrialRequest {
    pub input: PathBuf,
    pub settings: crate::settings::JobSettings,
    pub start: f64,
    pub duration: f64,
    pub metrics: bool,
}

/// Trial actions share one media probe and a cancellable workspace. The time
/// budget is per setting, split evenly across the source for distributed trials.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum TrialMode {
    #[default]
    Single,
    Multi,
    Recommend,
    Smart,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Sample {
    pub output: PathBuf,
    pub start: f64,
    pub duration: f64,
    pub bytes: u64,
    pub encode_secs: f64,
    pub psnr: Option<f64>,
    pub ssim: Option<f64>,
    pub vmaf: Option<f64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Candidate {
    pub encoder: String,
    pub level: u8,
    pub quality: String,
    pub est_full_bytes: u64,
    pub est_encode_secs: f64,
    /// The weakest measured segment, not the mean.
    pub score: f64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Recommendation {
    pub level: u8,
    pub metric: &'static str,
    pub threshold: f64,
    pub quality_met: bool,
    pub candidates: Vec<Candidate>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TrialResult {
    pub output: PathBuf,
    pub start: f64,
    /// Combined length and cost of all samples at the selected setting.
    pub segment_secs: f64,
    pub encode_secs: f64,
    pub bytes: u64,
    pub source_segment_bytes: Option<u64>,
    pub est_full_bytes: Option<u64>,
    /// True when the size estimate uses the full job's resolved audio and
    /// video rates. Starting a new GOP in every sample biases short ABR trials.
    pub size_from_bitrate: bool,
    pub est_encode_secs: Option<f64>,
    pub speed: Option<f64>,
    pub psnr: Option<f64>,
    pub ssim: Option<f64>,
    pub vmaf: Option<f64>,
    pub summary: PlanSummary,
    pub warnings: Vec<Notice>,
    pub samples: Vec<Sample>,
    pub recommendation: Option<Recommendation>,
}

#[derive(Debug)]
pub enum TrialError {
    Rejected(Notice),
    NeedsSelfTest { encoder: String, pix_fmt: String },
    Cancelled,
    Failed(String),
}

impl From<PlanError> for TrialError {
    fn from(e: PlanError) -> Self {
        match e {
            PlanError::Blocked(issues) => Self::Rejected(issues[0].notice.clone()),
            PlanError::NeedsSelfTest { encoder, pix_fmt } => Self::NeedsSelfTest { encoder, pix_fmt },
        }
    }
}

mod flac;
pub use flac::{FlacTrial, flac};

/// Interleaved float PCM (original L/R, result L/R) for a single Web Audio
/// clock. Decode a short preroll so lossy decoders settle after seeking.
pub async fn audio_compare(
    ffmpeg: &Path, job: &crate::job::Job, start: f64, cancel: &CancellationToken,
) -> Result<Vec<u8>, &'static str> {
    use crate::settings::JobSpec;
    let (index, copied) = match &job.spec {
        JobSpec::Audio(s) => (s.stream_index, false),
        JobSpec::Extract(s) if s.audio_workspace => (s.stream_index, true),
        _ => return Err("backend.listenFailed"),
    };
    if !start.is_finite() || start < 0.0 || !job.reusable() || job.state != crate::job::JobState::Done {
        return Err("backend.listenChanged");
    }
    let src = ff_path(job.spec.primary_input());
    let dst = ff_path(job.output.as_deref().ok_or("backend.fileMissing")?);
    // Raw streams can lose the container's codec delay and seek index on
    // extraction. Decode identical packets including priming on both sides,
    // then trim the joined PCM once. Even input -ss 0 can drop the first packet.
    // Start on a whole second at both sample rates. An explicit resampler
    // runs after input trimming, independent of each codec's packet boundary.
    let seek = if copied { 0.0 } else { (start.floor() - 3.0).max(0.0) };
    let skip = (start - seek).to_string();
    let offset = seek.to_string();
    let stereo = "aresample=48000:osf=flt:ochl=stereo,asetpts=N/SR/TB";
    let filter = format!("[0:{index}]{stereo}[a];[1:a:0]{stereo}[b];[a][b]join=inputs=2:channel_layout=quad:map=0.0-FL|0.1-FR|1.0-BL|1.1-BR");
    let mut args = vec!["-v", "error"];
    for path in [&src, &dst] {
        if copied { args.extend(["-flags2:a", "+skip_manual"]); }
        if seek > 0.0 { args.extend(["-ss", &offset]); }
        args.extend(["-i", path]);
    }
    args.extend(["-filter_complex", &filter, "-vn", "-sn", "-dn", "-ss", &skip, "-t", "12", "-f", "f32le", "pipe:1"]);
    let output = tokio::select! {
        _ = cancel.cancelled() => return Err("cancelled"),
        r = process::run_capture(ffmpeg, &args, std::time::Duration::from_secs(30)) => r.map_err(|_| "backend.listenFailed")?,
    };
    if !output.success() || output.stdout.is_empty() || output.stdout.len() > 12 * 48000 * 16 || output.stdout.len() % 16 != 0 {
        return Err("backend.listenFailed");
    }
    Ok(output.stdout)
}

async fn run_sample(
    ff: &FfmpegPaths, args: &[String], rife: Option<&crate::rife::Input>, dir: &Path, cancel: &CancellationToken,
) -> Result<(), TrialError> {
    if cancel.is_cancelled() { return Err(TrialError::Cancelled); }
    let opts = RunOptions { program: &ff.ffmpeg, args, cwd: Some(dir), log_path: None, stall_limit: None };
    match process::run_pass(opts, rife, cancel, |_| {}, |_| {}).await {
        Ok(Outcome::Success) => Ok(()),
        Ok(Outcome::Cancelled) => Err(TrialError::Cancelled),
        Ok(Outcome::Failed { tail, .. } | Outcome::Stalled { tail }) => Err(TrialError::Failed(tail.join("\n"))),
        Err(e) => Err(TrialError::Failed(e.to_string())),
    }
}

fn spans(mode: TrialMode, start: f64, budget: f64, total: Option<f64>) -> Vec<(f64, f64)> {
    let budget = budget.clamp(1.0, 60.0);
    let Some(total) = total else { return vec![(start.max(0.0), budget)]; };
    let len = budget.min(total);
    if mode == TrialMode::Single || total <= len || len < 3.0 {
        return vec![(start.clamp(0.0, total - len), len)];
    }
    let duration = len / 3.0;
    (0..3).map(|i| ((i as f64 + 0.5) * total / 3.0 - duration / 2.0, duration)).collect()
}

pub async fn run_trial(
    ff: &FfmpegPaths, caps: &Capabilities, req: &TrialRequest, work_dir: &Path, cancel: &CancellationToken,
) -> Result<TrialResult, TrialError> {
    analyze(ff, caps, req, work_dir, cancel, TrialMode::Single, |_, _| {}).await
}

/// Progress counts samples (including alternative settings), not encoder passes.
pub async fn analyze(
    ff: &FfmpegPaths, caps: &Capabilities, req: &TrialRequest, work_dir: &Path,
    cancel: &CancellationToken, mode: TrialMode, mut progress: impl FnMut(usize, usize),
) -> Result<TrialResult, TrialError> {
    if cancel.is_cancelled() { return Err(TrialError::Cancelled); }
    let media = tokio::select! {
        result = media::probe(&ff.ffprobe, &req.input) => result.map_err(|e| TrialError::Rejected(Notice::new(e.code())))?,
        _ = cancel.cancelled() => return Err(TrialError::Cancelled),
    };
    let mut s = req.settings.clone();
    let reject = |code| TrialError::Rejected(Notice::new(code));
    if s.video.mode == VideoMode::Copy { return Err(reject("trialCopyMode")); }
    let smart = mode == TrialMode::Smart;
    let recommend = mode == TrialMode::Recommend || smart;
    let video = media.main_video().ok_or_else(|| reject("noVideoStream"))?;
    let tf = &s.video.transforms;
    // Scores are not meaningful when frame timing/content no longer matches.
    let comparable = s.video.mode == VideoMode::Lossy && !tf.rife && tf.fps.is_none()
        && tf.rotate.is_none() && tf.crop.is_none() && s.subtitles.mode != SubtitleMode::Burn
        && video.hdr == media::HdrKind::Sdr;
    if recommend && (!comparable || !matches!(s.video.rate, RateControl::Level | RateControl::Native { .. })) {
        return Err(reject("trialNotComparable"));
    }
    // Include audio in the estimate even when copying it needs a decision.
    if s.audio.on_incompatible == IncompatiblePolicy::Ask {
        s.audio.on_incompatible = IncompatiblePolicy::Transcode;
    }
    s.output.faststart = false;
    if s.subtitles.mode != SubtitleMode::Burn {
        s.subtitles.mode = SubtitleMode::None;
        s.subtitles.external.clear();
    }
    std::fs::create_dir_all(work_dir).map_err(|e| TrialError::Failed(e.to_string()))?;
    let output = work_dir.join("preview");
    let env = PlanEnv { caps, threads: caps.cpu.logical.max(1), temp_output: &output, work_dir, keyframes: None };
    // Compare at most one usable encoder per codec, respecting the chosen
    // speed class, container, bit depth and chroma policy. No raw CRF copying.
    let mut profiles = Vec::new();
    if smart {
        let hardware = s.video.encoder.as_deref().and_then(crate::encoders::get)
            .map_or(s.video.speed == Speed::Gpu, |def| def.is_hardware());
        for codec in [VideoCodec::H264, VideoCodec::Hevc, VideoCodec::Av1] {
            let mut defs: Vec<_> = crate::encoders::for_codec(codec)
                .filter(|d| d.is_hardware() == hardware && caps.usable(d.name)).collect();
            defs.sort_by_key(|d| Some(d.name) != s.video.encoder.as_deref());
            for def in defs {
                let mut profile = s.clone();
                profile.video.codec = codec;
                profile.video.encoder = Some(def.name.into());
                profile.video.rate = RateControl::Level;
                if plan::plan_convert(&profile, &media, &env).is_ok() {
                    profiles.push(profile);
                    break;
                }
            }
        }
        s = profiles.first().ok_or_else(|| reject("smartNoEncoder"))?.clone();
    }
    // Resolve the original job *before* applying a sampling trim. This includes
    // its audio budget, actual readable duration and any requested trim.
    let full = plan::plan_convert(&s, &media, &env)?;
    let total = full.duration.filter(|d| d.is_finite() && *d > 0.0);
    if mode != TrialMode::Single && total.is_none() { return Err(reject("trialDurationUnknown")); }
    if let RateControl::TargetSize { two_pass, .. } = s.video.rate
        && let Some(kbps) = full.video_kbps
    {
        s.video.rate = RateControl::Bitrate { kbps, two_pass };
    }
    let offset = s.trim.map_or(0.0, |t| t.start);
    let spans = spans(mode, req.start, req.duration, total);
    let levels: &[u8] = if recommend { &[25, 50, 75] } else { &[s.video.level] };
    if !smart { profiles.push(s.clone()); }
    let total_work = spans.len() * levels.len() * profiles.len();
    let mut trials = Vec::new();
    let mut step = 0;
    let mut failed = None;
    'candidate: for index in 0..profiles.len() * levels.len() {
        let level = levels[index % levels.len()];
        let mut settings = profiles[index / levels.len()].clone();
        let mut summary = full.summary.clone();
        if recommend {
            settings.video.level = level;
            settings.video.rate = RateControl::Level;
            summary = plan::plan_convert(&settings, &media, &env)?.summary;
        }
        let mut samples = Vec::with_capacity(spans.len());
        for (part, &(at, duration)) in spans.iter().enumerate() {
            if cancel.is_cancelled() { return Err(TrialError::Cancelled); }
            progress(step, total_work);
            if cancel.is_cancelled() { return Err(TrialError::Cancelled); }
            let start = offset + at;
            settings.trim = Some(Trim { start, end: Some(start + duration) });
            let out = work_dir.join(format!("trial-{index}-{part}.{}", settings.output.container.ext()));
            let _ = std::fs::remove_file(&out);
            let env = PlanEnv { temp_output: &out, ..env };
            let plan = plan::plan_convert(&settings, &media, &env)?;
            if step == 0 {
                process::prepare(ff, &plan.prep, &media.path, work_dir, None, cancel).await
                    .map_err(|e| if cancel.is_cancelled() { TrialError::Cancelled } else { TrialError::Failed(e) })?;
            }
            let started = Instant::now();
            for pass in &plan.passes {
                if let Err(err) = run_sample(ff, &pass.args, plan.rife.as_ref(), work_dir, cancel).await {
                    if smart { let _ = std::fs::remove_file(&out); }
                    if !smart || cancel.is_cancelled() { return Err(err); }
                    failed = Some(err);
                    step += spans.len() - part;
                    continue 'candidate;
                }
            }
            let encode_secs = started.elapsed().as_secs_f64();
            let bytes = std::fs::metadata(&out).map_err(|e| TrialError::Failed(e.to_string()))?.len();
            if bytes == 0 { return Err(reject("trialEmpty")); }
            let (psnr, ssim, vmaf) = if comparable && (req.metrics || recommend) {
                metrics(ff, caps, &media, &plan, start, duration, &out, cancel).await
            } else {
                (None, None, None)
            };
            if smart { let _ = std::fs::remove_file(&out); }
            if cancel.is_cancelled() { return Err(TrialError::Cancelled); }
            if smart && ssim.is_none() && vmaf.is_none() {
                failed = Some(reject("trialNoMetrics"));
                step += spans.len() - part;
                continue 'candidate;
            }
            samples.push(Sample { output: out, start, duration, bytes, encode_secs, psnr, ssim, vmaf });
            step += 1;
        }
        let segment_secs: f64 = samples.iter().map(|p| p.duration).sum();
        let encode_secs: f64 = samples.iter().map(|p| p.encode_secs).sum();
        let bytes = samples.iter().map(|p| p.bytes).sum::<u64>();
        // A complete sample already has a measured size. For partial ABR
        // trials use the planned rate across the full duration, including
        // audio and muxing, instead of scaling repeated encoder startup costs.
        let budget = full.summary.est_size.filter(|_| full.video_kbps.is_some()
            && total.is_some_and(|d| d > segment_secs + 0.001));
        let mean = |field: fn(&Sample) -> Option<f64>| {
            samples.iter().map(field).sum::<Option<f64>>().map(|sum| sum / samples.len() as f64)
        };
        trials.push((level, TrialResult {
            output: samples[0].output.clone(), start: samples[0].start, segment_secs, encode_secs, bytes,
            source_segment_bytes: media.duration.filter(|&d| d > 0.0).map(|d| (media.size as f64 * segment_secs / d) as u64),
            est_full_bytes: budget.or_else(|| total.map(|d| (bytes as f64 * d / segment_secs).round() as u64)),
            size_from_bitrate: budget.is_some(),
            est_encode_secs: total.map(|d| encode_secs * d / segment_secs),
            speed: (encode_secs > 0.0).then(|| segment_secs / encode_secs),
            psnr: mean(|p| p.psnr), ssim: mean(|p| p.ssim), vmaf: mean(|p| p.vmaf),
            summary, warnings: full.warnings.clone(), samples, recommendation: None,
        }));
    }
    progress(step, total_work);
    if trials.is_empty() { return Err(failed.unwrap_or_else(|| reject("trialNoMetrics"))); }
    if !recommend { return Ok(trials.remove(0).1); }
    let vmaf = trials.iter().all(|(_, t)| t.vmaf.is_some());
    let (metric, threshold) = if vmaf { ("VMAF", 93.0) } else { ("SSIM", 0.96) };
    let mut candidates = Vec::new();
    for &(level, ref trial) in &trials {
        let score = trial.samples.iter().map(|x| if vmaf { x.vmaf } else { x.ssim })
            .try_fold(f64::INFINITY, |m, s| s.map(|s| m.min(s)))
            .ok_or_else(|| reject("trialNoMetrics"))?;
        candidates.push(Candidate {
            encoder: trial.summary.encoder.clone().unwrap_or_default(),
            level, quality: trial.summary.quality.clone().unwrap_or_default(),
            est_full_bytes: trial.est_full_bytes.unwrap(), est_encode_secs: trial.est_encode_secs.unwrap(), score,
        });
    }
    let best = best_candidate(&candidates, threshold);
    let (_, mut selected) = trials.swap_remove(best);
    if smart {
        selected.samples.clear();
        selected.output.clear();
    } else {
        for (_, other) in trials {
            for sample in other.samples { let _ = std::fs::remove_file(sample.output); }
        }
    }
    selected.recommendation = Some(Recommendation {
        level: candidates[best].level, metric, threshold, quality_met: candidates[best].score >= threshold, candidates,
    });
    Ok(selected)
}

/// Prefer the smallest output that clears the floor in *every* segment.
/// If none qualify, show the best measured quality with an explicit warning.
fn best_candidate(options: &[Candidate], threshold: f64) -> usize {
    options.iter().enumerate().min_by(|(_, a), (_, b)| {
        if a.score >= threshold && b.score >= threshold {
            a.est_full_bytes.cmp(&b.est_full_bytes).then_with(|| b.score.total_cmp(&a.score))
        } else {
            b.score.total_cmp(&a.score).then_with(|| a.est_full_bytes.cmp(&b.est_full_bytes))
        }
    }).unwrap().0
}

fn number_after(text: &str, marker: &str, key: &str) -> Option<f64> {
    let line = text.lines().rev().find(|l| l.contains(marker) && l.contains(key))?;
    let rest = &line[line.find(key)? + key.len()..];
    rest.split_whitespace().next()?.trim_end_matches(',').parse().ok()
}

/// PSNR/SSIM (+VMAF when libvmaf exists) of the encoded segment against the same
/// source segment, decoded once and compared at the source's display size.
#[allow(clippy::too_many_arguments)]
async fn metrics(
    ff: &FfmpegPaths,
    caps: &Capabilities,
    media: &crate::media::MediaInfo,
    plan: &plan::EncodePlan,
    start: f64,
    seg: f64,
    out: &Path,
    cancel: &CancellationToken,
) -> (Option<f64>, Option<f64>, Option<f64>) {
    let (Some(v), Some(ev)) = (media.main_video(), plan.expected.video.as_ref()) else { return (None, None, None) };
    let (w, h) = v.display_dims();
    let fmt = if v.bit_depth.unwrap_or(8) > 8 { "yuv420p10le" } else { "yuv420p" };
    let scale = if (ev.width, ev.height) != (w, h) { format!("scale={w}:{h}:flags=bicubic,") } else { String::new() };
    // Comparable encodes pass through one output frame per input frame. Pair
    // by index on a shared clock in the metric filters only: MKV and MP4
    // timestamps can round in opposite directions, including on VFR clips.
    // Stop at the shorter stream instead of repeating a boundary frame.
    let align = "settb=1/30,setpts=N";
    // Some builds advertise libvmaf even if the model cannot be loaded.
    // Re-run the measurements without it rather than guessing a score.
    let mut vmaf = caps.has_filter("libvmaf");
    loop {
        if cancel.is_cancelled() { return (None, None, None); }
        let video_index = v.index;
        let n = if vmaf { 3 } else { 2 };
        let mut graph = format!(
            "[0:{video_index}]{align},format={fmt},split={n}[r1][r2]{r3};[1:v]{align},{scale}format={fmt},split={n}[d1][d2]{d3};[d1][r1]psnr=shortest=1[o1];[d2][r2]ssim=shortest=1[o2]",
            r3 = if vmaf { "[r3]" } else { "" },
            d3 = if vmaf { "[d3]" } else { "" },
        );
        if vmaf {
            graph.push_str(&format!(";[d3][r3]libvmaf=n_threads={}:shortest=1[o3]", caps.cpu.logical.max(1)));
        }
        let (ss, t) = (format!("{start:.3}"), format!("{seg:.3}"));
        let (src, dst) = (ff_path(&media.path), ff_path(out));
        let mut args: Vec<&str> = vec!["-hide_banner", "-nostdin", "-v", "info", "-ss", &ss, "-t", &t, "-i", &src, "-i", &dst, "-filter_complex", &graph];
        args.extend(["-map", "[o1]", "-f", "null", "-", "-map", "[o2]", "-f", "null", "-"]);
        if vmaf {
            args.extend(["-map", "[o3]", "-f", "null", "-"]);
        }
        let run = process::run_capture(&ff.ffmpeg, &args, std::time::Duration::from_secs(900));
        let result = tokio::select! {
            r = run => r,
            _ = cancel.cancelled() => return (None, None, None),
        };
        let Ok(o) = result else { return (None, None, None) };
        if !o.success() && vmaf {
            vmaf = false;
            continue;
        }
        if !o.success() { return (None, None, None); }
        let text = &o.stderr;
        return (
            number_after(text, "PSNR", "average:").filter(|v| v.is_finite()),
            number_after(text, "SSIM", "All:").filter(|v| v.is_finite()),
            if vmaf { number_after(text, "VMAF", "score:").filter(|v| v.is_finite()) } else { None },
        );
    }
}

/// One frame as PNG, scaled down to `max_width`, at `time` seconds (accurate seek).
pub async fn extract_frame(ffmpeg: &Path, input: &Path, time: f64, max_width: u32, out: &Path) -> Result<(), String> {
    let (ss, vf) = (format!("{:.3}", time.max(0.0)), format!("scale='min({max_width},iw)':-2:flags=lanczos"));
    let (src, dst) = (ff_path(input), ff_path(out));
    let args = ["-hide_banner", "-nostdin", "-v", "error", "-y", "-ss", &ss, "-i", &src, "-map", "0:V:0", "-frames:v", "1", "-vf", &vf, "-update", "1", "-f", "image2", "-c:v", "png", &dst];
    match process::run_capture(ffmpeg, &args, std::time::Duration::from_secs(120)).await {
        Ok(o) if o.success() && out.exists() => Ok(()),
        Ok(o) => Err(o.stderr_tail(3)),
        Err(e) => Err(e.to_string()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn short_clips_are_sampled_once_and_manual_ranges_are_clamped() {
        assert_eq!(spans(TrialMode::Multi, 1.0, 10.0, Some(2.5)), vec![(0.0, 2.5)]);
        assert_eq!(spans(TrialMode::Single, 29.0, 5.0, Some(30.0)), vec![(25.0, 5.0)]);
        assert_eq!(spans(TrialMode::Multi, 0.0, 6.0, Some(30.0)), vec![(4.0, 2.0), (14.0, 2.0), (24.0, 2.0)]);
    }

    #[test]
    fn weakest_scene_must_clear_the_floor_before_saving_space() {
        let choice = |level, score, est_full_bytes| Candidate {
            level, score, est_full_bytes, encoder: String::new(), quality: String::new(), est_encode_secs: 1.0,
        };
        let options = [choice(25, 97.0, 1000), choice(50, 93.0, 750), choice(75, 88.0, 500)];
        assert_eq!(best_candidate(&options, 93.0), 1);
        assert_eq!(best_candidate(&options, 99.0), 0);
        assert_eq!(best_candidate(&options, 85.0), 2);
    }
}
