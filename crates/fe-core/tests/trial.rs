//! Trial encodes ("试压") and frame extraction against the real backend.

mod common;

use common::*;
use fe_core::settings::*;
use fe_core::trial::{self, TrialError, TrialRequest};
use tokio_util::sync::CancellationToken;

fn req(codec: VideoCodec, mode: VideoMode) -> TrialRequest {
    let mut s = JobSettings::default();
    s.video.codec = codec;
    s.video.mode = mode;
    TrialRequest { input: media("long_720p.mp4"), settings: s, start: 5.0, duration: 3.0, metrics: true }
}

#[tokio::test(flavor = "multi_thread")]
async fn trial_encodes_a_segment_and_reports_size_time_and_metrics() {
    let caps = capabilities().await;
    let work = tempfile::tempdir().unwrap();
    let r = trial::run_trial(&ffmpeg(), &caps, &req(VideoCodec::Av1, VideoMode::Lossy), work.path(), &CancellationToken::new()).await.unwrap();
    assert!(r.bytes > 0 && r.output.exists());
    assert!((r.segment_secs - 3.0).abs() < 0.2, "{}", r.segment_secs);
    assert!(r.encode_secs > 0.0);
    let est = r.est_full_bytes.unwrap();
    assert!(est > r.bytes * 5 && est < r.bytes * 8, "20 s / 3 s extrapolation: {est} vs {}", r.bytes);
    assert!(r.psnr.unwrap() > 25.0, "psnr {:?}", r.psnr);
    assert!(r.ssim.unwrap() > 0.8 && r.ssim.unwrap() <= 1.0, "ssim {:?}", r.ssim);
    if caps.has_filter("libvmaf") {
        let v = r.vmaf.unwrap();
        assert!((0.0..=100.0).contains(&v), "vmaf {v}");
    }
    assert_eq!(r.summary.encoder.as_deref(), Some("libsvtav1"));
}

#[tokio::test(flavor = "multi_thread")]
async fn target_size_trial_uses_the_whole_video_budget() {
    let work = tempfile::tempdir().unwrap();
    let caps = capabilities().await;
    let mut args = req(VideoCodec::H264, VideoMode::Lossy);
    args.settings.video.speed = Speed::Fast;
    args.settings.video.hw_decode = false;
    args.metrics = false;
    args.duration = 5.0;
    args.start = 6.0;
    for two_pass in [false, true] {
        args.settings.video.rate = RateControl::TargetSize { megabytes: 3.0, two_pass };
        let result = trial::run_trial(&ffmpeg(), &caps, &args, work.path(), &CancellationToken::new()).await.unwrap();
        let estimate = result.est_full_bytes.unwrap();
        assert!(result.size_from_bitrate);
        assert_eq!(Some(estimate), result.summary.est_size);
        assert!((2_990_000..=3_000_000).contains(&estimate), "20s source, 5s trial, 3 MB total target, got {estimate}");
        // Check the actual sample independently from the full-job estimate.
        assert!((400_000..1_250_000).contains(&result.bytes), "5s sample used {} bytes", result.bytes);
    }
    args.settings.video.rate = RateControl::TargetSize { megabytes: 0.2, two_pass: false };
    let err = trial::run_trial(&ffmpeg(), &caps, &args, work.path(), &CancellationToken::new()).await.unwrap_err();
    assert!(matches!(err, TrialError::Rejected(n) if n.code == "targetSizeTooSmall"));
}

#[tokio::test(flavor = "multi_thread")]
async fn lossless_trial_reports_size_but_no_similarity_scores() {
    let caps = capabilities().await;
    let work = tempfile::tempdir().unwrap();
    let r = trial::run_trial(&ffmpeg(), &caps, &req(VideoCodec::H264, VideoMode::Lossless), work.path(), &CancellationToken::new()).await.unwrap();
    assert!(r.bytes > 0);
    assert_eq!((r.psnr, r.ssim, r.vmaf), (None, None, None), "lossless is verified by hashes, not scores");
}

#[tokio::test(flavor = "multi_thread")]
async fn copy_mode_has_nothing_to_trial() {
    let caps = capabilities().await;
    let work = tempfile::tempdir().unwrap();
    let e = trial::run_trial(&ffmpeg(), &caps, &req(VideoCodec::H264, VideoMode::Copy), work.path(), &CancellationToken::new()).await.unwrap_err();
    assert!(matches!(e, TrialError::Rejected(ref n) if n.code == "trialCopyMode"), "{e:?}");
}

#[tokio::test(flavor = "multi_thread")]
async fn frames_can_be_extracted_for_side_by_side_compare() {
    let work = tempfile::tempdir().unwrap();
    let out = work.path().join("预览 frame.png");
    trial::extract_frame(&ffmpeg().ffmpeg, &media("rotated.mp4"), 1.0, 480, &out).await.unwrap();
    let bytes = std::fs::read(&out).unwrap();
    assert_eq!(&bytes[1..4], b"PNG");
}

#[tokio::test(flavor = "multi_thread")]
async fn rife_trial_trims_and_keeps_duration() {
    if fe_core::rife::directory().is_none() { return; }
    let work = tempfile::tempdir().unwrap();
    let mut args = req(VideoCodec::H264, VideoMode::Lossy);
    args.settings.video.transforms.rife = true;
    args.input = media("rife_low.mp4");
    args.settings.video.transforms.rife_fps = RifeFps::Fps30;
    args.start = 0.5;
    args.duration = 1.0;
    let result = trial::run_trial(&ffmpeg(), &capabilities().await, &args, work.path(), &CancellationToken::new()).await.unwrap();
    let info = fe_core::media::probe(&ffmpeg().ffprobe, &result.output).await.unwrap();
    assert_eq!(info.main_video().unwrap().nb_frames, Some(30));
    assert!(result.ssim.is_none());
}

#[tokio::test(flavor = "multi_thread")]
async fn smart_tests_compatible_encoders_and_applies_the_winning_snapshot() {
    let mut caps = capabilities().await;
    let work = tempfile::tempdir().unwrap();
    let r = rig().await;
    let mut args = req(VideoCodec::H264, VideoMode::Lossy);
    args.input = media("h264_aac.mp4");
    args.settings.output.dir = OutputDir::Custom;
    args.settings.output.custom_dir = Some(r.out_dir());
    args.settings.video.speed = Speed::Fast;
    args.settings.video.hw_decode = false;
    args.settings.video.encoder = Some("unavailable".into());
    caps.encoders.retain(|e| e.name == "libx264" || e.name == "libx265");
    let mut progress = vec![];
    let result = trial::analyze(&ffmpeg(), &caps, &args, work.path(), &CancellationToken::new(),
        trial::TrialMode::Smart, |i, n| progress.push((i, n))).await.unwrap();
    let rec = result.recommendation.unwrap();
    assert_eq!(rec.candidates.len(), 6);
    for enc in ["libx264", "libx265"] {
        assert_eq!(rec.candidates.iter().filter(|c| c.encoder == enc).count(), 3);
    }
    assert_eq!(progress.last(), Some(&(18, 18)));
    let winner = rec.candidates.iter().find(|c| Some(&c.encoder) == result.summary.encoder.as_ref() && c.level == rec.level).unwrap();
    assert_eq!(winner.est_full_bytes, result.est_full_bytes.unwrap());
    assert_eq!(winner.score >= rec.threshold, rec.quality_met);
    if rec.quality_met {
        assert!(rec.candidates.iter().filter(|c| c.score >= rec.threshold).all(|c| c.est_full_bytes >= winner.est_full_bytes));
    }
    assert!(walk(work.path()).iter().all(|p| !p.is_file()), "batch measurements leave no clips");
    let mut settings = args.settings.clone();
    settings.video.codec = fe_core::encoders::get(&winner.encoder).unwrap().codec;
    settings.video.encoder = Some(winner.encoder.clone());
    settings.video.level = rec.level;
    let ids = r.engine.enqueue(vec![JobSpec::Convert { input: args.input.clone(), settings }]);
    let j = wait_terminal(&r.engine, &ids, std::time::Duration::from_secs(180)).await.remove(0);
    assert_done(&j);
    let plan = j.plan.unwrap();
    assert_eq!(plan.encoder, result.summary.encoder);
    assert_eq!(plan.quality, result.summary.quality);
    args.settings.video.transforms.rife = true;
    assert!(matches!(trial::analyze(&ffmpeg(), &caps, &args, work.path(), &CancellationToken::new(),
        trial::TrialMode::Smart, |_, _| {}).await, Err(TrialError::Rejected(n)) if n.code == "trialNotComparable"));
}

#[tokio::test(flavor = "multi_thread")]
async fn smart_gpu_mode_only_recommends_available_hardware_and_supports_cancel() {
    let work = tempfile::tempdir().unwrap();
    let mut caps = capabilities().await;
    let mut args = req(VideoCodec::H264, VideoMode::Lossy);
    args.input = media("h264_aac.mp4");
    args.settings.video.speed = Speed::Gpu;
    args.duration = 1.0;
    let mode = trial::TrialMode::Smart;
    let cancel = CancellationToken::new();
    if caps.usable("h264_videotoolbox") {
        let result = trial::analyze(&ffmpeg(), &caps, &args, work.path(), &cancel, mode, |_, _| {}).await.unwrap();
        assert!(result.summary.hw);
        assert!(result.recommendation.unwrap().candidates.iter().all(|c| c.encoder.ends_with("_videotoolbox")));
    }
    caps.encoders.retain(|e| !e.hardware);
    assert!(matches!(trial::analyze(&ffmpeg(), &caps, &args, work.path(), &cancel, mode, |_, _| {}).await,
        Err(TrialError::Rejected(n)) if n.code == "smartNoEncoder"));
    args.settings.video.speed = Speed::Fast;
    let result = trial::analyze(&ffmpeg(), &caps, &args, work.path(), &cancel, mode, |done, _| {
        if done == 1 { cancel.cancel(); }
    }).await;
    assert!(matches!(result, Err(TrialError::Cancelled)));
    assert!(walk(work.path()).iter().all(|p| !p.is_file()));
}

#[tokio::test(flavor = "multi_thread")]
async fn three_samples_cover_the_source_and_recommend_real_settings() {
    let work = tempfile::tempdir().unwrap();
    let caps = capabilities().await;
    let mut args = req(VideoCodec::H264, VideoMode::Lossy);
    args.settings.video.speed = Speed::Fast;
    args.settings.video.hw_decode = false;
    let mut ticks = Vec::new();
    let r = trial::analyze(&ffmpeg(), &caps, &args, work.path(), &CancellationToken::new(),
        trial::TrialMode::Recommend, |i, n| ticks.push((i, n))).await.unwrap();
    assert_eq!(ticks, (0..=9).map(|i| (i, 9)).collect::<Vec<_>>());
    assert_eq!(r.samples.len(), 3);
    assert_eq!(r.segment_secs, 3.0);
    assert!(!r.size_from_bitrate);
    assert_eq!(r.bytes, r.samples.iter().map(|p| p.bytes).sum::<u64>());
    assert_eq!(r.est_full_bytes.unwrap(), (r.bytes as f64 * 20.0 / 3.0).round() as u64);
    assert!(r.est_encode_secs.unwrap() > r.encode_secs * 6.0);
    for (i, p) in r.samples.iter().enumerate() {
        assert!(p.output.exists() && p.bytes > 0 && p.ssim.is_some());
        assert!((p.start + 0.5 - (i as f64 + 0.5) * 20.0 / 3.0).abs() < 0.001);
    }
    let rec = r.recommendation.unwrap();
    assert_eq!(rec.candidates.len(), 3);
    let chosen = rec.candidates.iter().find(|c| c.level == rec.level).unwrap();
    assert_eq!(r.summary.quality.unwrap(), chosen.quality);
    assert_eq!(chosen.est_full_bytes, r.est_full_bytes.unwrap());
    assert_eq!(chosen.score >= rec.threshold, rec.quality_met);
    assert_eq!(rec.metric, if caps.has_filter("libvmaf") { "VMAF" } else { "SSIM" });
    assert_eq!(walk(work.path()).into_iter().filter(|p| p.extension().unwrap_or_default() == "mp4").count(), 3);
    eprintln!("recommended {rec:?}");
}

#[tokio::test(flavor = "multi_thread")]
async fn quality_compares_matching_frames_across_container_time_bases() {
    let work = tempfile::tempdir().unwrap();
    let caps = capabilities().await;
    let mut args = req(VideoCodec::H264, VideoMode::Lossy);
    args.settings.video.speed = Speed::Fast;
    args.settings.video.hw_decode = false;
    args.settings.video.level = 25;
    // MKV stores these timestamps in milliseconds. MP4 rounds them to a
    // different clock. A floor-based match often picks the preceding frame.
    for file in ["multi_audio.mkv", "vfr.mkv"] {
        args.input = media(file);
        let r = trial::analyze(&ffmpeg(), &caps, &args, work.path(), &CancellationToken::new(),
            trial::TrialMode::Multi, |_, _| {}).await.unwrap();
        assert_eq!(r.samples.len(), 3);
        for sample in r.samples {
            assert!(sample.ssim.unwrap() > 0.99, "{file}: {sample:?}");
            if let Some(vmaf) = sample.vmaf {
                assert!(vmaf > 93.0, "{file}: {sample:?}");
            }
        }
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn multi_uses_full_budget_and_can_be_cancelled_between_samples() {
    let work = tempfile::tempdir().unwrap();
    let mut args = req(VideoCodec::H264, VideoMode::Lossy);
    args.settings.video.rate = RateControl::TargetSize { megabytes: 3.0, two_pass: false };
    args.settings.video.speed = Speed::Fast;
    args.settings.video.hw_decode = false;
    args.duration = 6.0;
    args.metrics = false;
    let cap = capabilities().await;
    let token = CancellationToken::new();
    let r = trial::analyze(&ffmpeg(), &cap, &args, work.path(), &token, trial::TrialMode::Multi, |_, _| {}).await.unwrap();
    assert_eq!(r.samples.len(), 3);
    assert!(r.size_from_bitrate);
    assert_eq!(r.est_full_bytes, r.summary.est_size);
    assert!((2_990_000..=3_000_000).contains(&r.est_full_bytes.unwrap()));
    assert!(r.bytes < 1_800_000);
    assert!(r.recommendation.is_none());
    let err = trial::analyze(&ffmpeg(), &cap, &args, work.path(), &token, trial::TrialMode::Recommend, |_, _| {}).await.unwrap_err();
    assert!(matches!(err, TrialError::Rejected(n) if n.code == "trialNotComparable"));
    let err = trial::analyze(&ffmpeg(), &cap, &args, work.path(), &token, trial::TrialMode::Multi, |i, _| if i == 1 { token.cancel(); }).await.unwrap_err();
    assert!(matches!(err, TrialError::Cancelled));
}

#[tokio::test(flavor = "multi_thread")]
async fn average_rate_trial_uses_planned_size_until_the_entire_clip_is_measured() {
    let work = tempfile::tempdir().unwrap();
    let caps = capabilities().await;
    let mut args = req(VideoCodec::H264, VideoMode::Lossy);
    args.settings.video.rate = RateControl::Bitrate { kbps: 1000, two_pass: false };
    args.settings.video.speed = Speed::Fast;
    args.settings.video.hw_decode = false;
    args.settings.trim = Some(Trim { start: 3.0, end: Some(8.0) });
    args.metrics = false;
    args.start = 0.5;
    let token = CancellationToken::new();
    let partial = trial::run_trial(&ffmpeg(), &caps, &args, work.path(), &token).await.unwrap();
    assert_eq!(partial.start, 3.5);
    assert!(partial.size_from_bitrate);
    assert_eq!(partial.est_full_bytes, partial.summary.est_size);
    assert!((630_000..900_000).contains(&partial.est_full_bytes.unwrap()));
    args.duration = 10.0;
    let whole = trial::run_trial(&ffmpeg(), &caps, &args, work.path(), &token).await.unwrap();
    assert!(!whole.size_from_bitrate);
    assert_eq!(whole.start, 3.0);
    assert_eq!(whole.segment_secs, 5.0);
    assert_eq!(whole.est_full_bytes, Some(whole.bytes));
}

#[tokio::test(flavor = "multi_thread")]
async fn short_recommendation_uses_the_whole_clip_and_ssim_without_vmaf() {
    let mut caps = capabilities().await;
    caps.filters.retain(|s| s != "libvmaf");
    let work = tempfile::tempdir().unwrap();
    let mut args = req(VideoCodec::H264, VideoMode::Lossy);
    args.input = media("h264_aac.mp4");
    args.settings.video.hw_decode = false;
    args.duration = 10.0;
    let mut progress = Vec::new();
    let result = trial::analyze(&ffmpeg(), &caps, &args, work.path(), &CancellationToken::new(),
        trial::TrialMode::Recommend, |i, n| progress.push((i, n))).await.unwrap();
    assert_eq!(progress, [(0, 3), (1, 3), (2, 3), (3, 3)]);
    assert_eq!(result.samples.len(), 1);
    assert_eq!(result.samples[0].start, 0.0);
    assert_eq!(result.est_full_bytes, Some(result.bytes));
    assert!(result.vmaf.is_none());
    let rec = result.recommendation.unwrap();
    assert_eq!(rec.metric, "SSIM");
    assert_eq!(rec.threshold, 0.96);
    assert!(rec.candidates.iter().all(|c| (0.0..=1.0).contains(&c.score)));
}

#[cfg(target_os = "macos")]
#[tokio::test(flavor = "multi_thread")]
async fn videotoolbox_recommendation_can_be_applied_to_a_verified_job() {
    let caps = capabilities().await;
    if !caps.encoder("h264_videotoolbox").is_some_and(|e| e.usable && e.quality_mode) {
        eprintln!("VideoToolbox quality mode unavailable, skipping hardware trial");
        return;
    }
    let work = tempfile::tempdir().unwrap();
    let rig = rig().await;
    let mut args = req(VideoCodec::H264, VideoMode::Lossy);
    args.settings.video.speed = Speed::Gpu;
    args.settings.output.dir = OutputDir::Custom;
    args.settings.output.custom_dir = Some(rig.out_dir());
    let r = trial::analyze(&ffmpeg(), &caps, &args, work.path(), &CancellationToken::new(),
        trial::TrialMode::Recommend, |_, _| {}).await.unwrap();
    let rec = r.recommendation.unwrap();
    assert!(r.summary.hw && rec.candidates.len() == 3);
    args.settings.video.level = rec.level;
    let ids = rig.engine.enqueue(vec![JobSpec::Convert { input: args.input, settings: args.settings }]);
    let j = wait_terminal(&rig.engine, &ids, std::time::Duration::from_secs(180)).await.remove(0);
    assert_done(&j);
    assert_eq!(j.plan.as_ref().unwrap().encoder, r.summary.encoder);
    assert_eq!(j.plan.as_ref().unwrap().quality, r.summary.quality);
    assert!(check_ok(&j, "decode") && check_ok(&j, "streamCopy:1"));
    eprintln!("VideoToolbox {:?}, estimate {:?}, verified output {:?}", rec, r.est_full_bytes, j.output_size);
    rig.engine.shutdown().await;
}

#[tokio::test]
async fn flac_samples_compare_identical_pcm_and_leave_no_files() {
    let ff = ffmpeg();
    let caps = capabilities().await;
    let dir = tempfile::tempdir().unwrap();
    let input = dir.path().join("采样 24 bit.wav");
    let work = dir.path().join("preview");
    std::fs::create_dir(&work).unwrap();
    assert!(std::process::Command::new(&ff.ffmpeg)
        .args(["-v", "error", "-f", "lavfi", "-i", "anoisesrc=d=48:s=24000:seed=221", "-c:a", "pcm_s24le"])
        .arg(&input).status().unwrap().success());
    let source = fe_core::media::probe(&ff.ffprobe, &input).await.unwrap();
    let cancel = CancellationToken::new();
    let mut progress = Vec::new();
    let result = trial::flac(&ff, &caps, &source, 0, &work, &cancel, |n| progress.push(n)).await.unwrap();
    assert_eq!(progress, [1, 2, 3]);
    assert_eq!(result.segments, 10);
    assert!((result.sample_secs - 30.0).abs() < 0.01);
    assert_eq!(result.levels.len(), 3);
    for (item, level) in result.levels.iter().zip([5, 8, 12]) {
        assert_eq!(item.level, level);
        assert!(item.encode_secs > 0.0);
        assert!((item.est_full_bytes as f64 / source.size as f64 - 1.0).abs() < 0.06);
    }
    let mut unknown = source.clone();
    unknown.duration = None;
    unknown.audio[0].duration = None;
    let error = trial::flac(&ff, &caps, &unknown, 0, &work, &cancel, |_| {}).await.unwrap_err();
    assert!(matches!(error, TrialError::Rejected(n) if n.code == "audioDurationUnknown"));
    let short = fe_core::media::probe(&ff.ffprobe, &media("pcm_audio.mov")).await.unwrap();
    let track = short.audio[0].index;
    let result = trial::flac(&ff, &caps, &short, track, &work, &cancel, |_| {}).await.unwrap();
    assert_eq!(result.segments, 1);
    assert!((result.sample_secs - 3.0).abs() < 0.05);
    assert_eq!(result.levels[0].est_full_bytes, result.levels[0].bytes);
    let mut incomplete = short.clone();
    incomplete.audio[0].duration = Some(8.0);
    let err = trial::flac(&ff, &caps, &incomplete, track, &work, &cancel, |_| {}).await.unwrap_err();
    assert!(matches!(err, TrialError::Rejected(n) if n.code == "audioSampleShort"));
    assert!(matches!(trial::flac(&ff, &caps, &short, 999, &work, &cancel, |_| {}).await, Err(TrialError::Rejected(_))));
    let stop = trial::flac(&ff, &caps, &source, 0, &work, &cancel, |_| cancel.cancel()).await;
    assert!(matches!(stop, Err(TrialError::Cancelled)));
    assert_eq!(work.read_dir().unwrap().count(), 0);
}
