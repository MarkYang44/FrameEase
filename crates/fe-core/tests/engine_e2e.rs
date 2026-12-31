//! End-to-end tests against the real FFmpeg backend and generated media.
//! Run with: cargo test -p fe-core --test engine_e2e -- --test-threads=1

mod common;

use common::*;
use fe_core::engine::Concurrency;
use fe_core::job::JobState;
use fe_core::settings::*;
use fe_core::store::{self, QUEUE_VERSION, QueueFile};
use std::path::{Path, PathBuf};
use std::time::Duration;

const T: Duration = Duration::from_secs(180);

fn out(dir: &Path) -> OutputSettings {
    OutputSettings { dir: OutputDir::Custom, custom_dir: Some(dir.to_path_buf()), ..OutputSettings::default() }
}

fn convert(input: PathBuf, codec: VideoCodec, mode: VideoMode, container: Container, out_dir: &Path) -> JobSpec {
    let mut s = JobSettings::default();
    s.video.codec = codec;
    s.video.mode = mode;
    s.video.speed = Speed::Fast;
    s.output = out(out_dir);
    s.output.container = container;
    JobSpec::Convert { input, settings: s }
}

fn with(spec: JobSpec, f: impl FnOnce(&mut JobSettings)) -> JobSpec {
    match spec {
        JobSpec::Convert { input, mut settings } => {
            f(&mut settings);
            JobSpec::Convert { input, settings }
        }
        other => other,
    }
}

async fn probe(p: &Path) -> fe_core::media::MediaInfo {
    fe_core::media::probe(&ffmpeg().ffprobe, p).await.unwrap()
}

#[tokio::test(flavor = "multi_thread")]
async fn h264_to_av1_to_h264_round_trip_is_verified() {
    let r = rig().await;
    let ids = r.engine.enqueue(vec![convert(media("h264_aac.mp4"), VideoCodec::Av1, VideoMode::Lossy, Container::Mkv, &r.out_dir())]);
    let av1 = wait_terminal(&r.engine, &ids, T).await.remove(0);
    assert_done(&av1);
    assert!(check_ok(&av1, "streamCopy:1"), "copied AAC is hash-identical");
    let av1_out = av1.output.clone().unwrap();
    assert_eq!(probe(&av1_out).await.main_video().unwrap().codec, "av1");

    let ids = r.engine.enqueue(vec![convert(av1_out, VideoCodec::H264, VideoMode::Lossy, Container::Mp4, &r.out_dir())]);
    let h264 = wait_terminal(&r.engine, &ids, T).await.remove(0);
    assert_done(&h264);
    let m = probe(h264.output.as_ref().unwrap()).await;
    assert_eq!(m.main_video().unwrap().codec, "h264");
    assert_eq!((m.main_video().unwrap().width, m.main_video().unwrap().height), (640, 360));
    assert_eq!(m.audio[0].codec, "aac");
    assert!(check_ok(&h264, "frameCount") && check_ok(&h264, "decode"));
}

#[tokio::test(flavor = "multi_thread")]
async fn lossless_encoders_are_verified_frame_by_frame() {
    let r = rig().await;
    let src = media("h264_aac.mp4");
    let ids = r.engine.enqueue(vec![
        convert(src.clone(), VideoCodec::H264, VideoMode::Lossless, Container::Mkv, &r.out_dir()),
        convert(src.clone(), VideoCodec::Av1, VideoMode::Lossless, Container::Mkv, &r.out_dir()),
        convert(src.clone(), VideoCodec::Ffv1, VideoMode::Lossless, Container::Mkv, &r.out_dir()),
        convert(media("hevc_10bit.mkv"), VideoCodec::Hevc, VideoMode::Lossless, Container::Mkv, &r.out_dir()),
    ]);
    for j in wait_terminal(&r.engine, &ids, T).await {
        assert_done(&j);
        assert!(check_ok(&j, "lossless"), "{} must pass the frame hash check", j.name);
        assert!(j.plan.as_ref().unwrap().lossless);
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn unicode_and_special_character_paths_work_end_to_end() {
    let r = rig().await;
    let src = media("中文 目录/旅行 vlog #1 (最终版) & 東京タワー 'test'.mp4");
    let jp = media("中文 目录/日本語 フォルダ/猫の動画 [AV1] 100%.mkv");
    let out_dir = r.dir.path().join("出力 フォルダ #2 & 'x'");
    let ids = r.engine.enqueue(vec![
        convert(src, VideoCodec::Av1, VideoMode::Lossy, Container::Mp4, &out_dir),
        convert(jp, VideoCodec::H264, VideoMode::Lossy, Container::Mp4, &out_dir),
    ]);
    let jobs = wait_terminal(&r.engine, &ids, T).await;
    for j in &jobs {
        assert_done(j);
    }
    let name = jobs[0].output.as_ref().unwrap().file_name().unwrap().to_string_lossy().into_owned();
    assert_eq!(name, "旅行 vlog #1 (最终版) & 東京タワー 'test'_av1.mp4");
    let name = jobs[1].output.as_ref().unwrap().file_name().unwrap().to_string_lossy().into_owned();
    assert_eq!(name, "猫の動画 [AV1] 100%_h264.mp4");
}

#[tokio::test(flavor = "multi_thread")]
async fn no_audio_multi_audio_and_subtitles() {
    let r = rig().await;
    let ids = r.engine.enqueue(vec![
        convert(media("no_audio.mp4"), VideoCodec::Hevc, VideoMode::Lossy, Container::Mp4, &r.out_dir()),
        convert(media("multi_audio.mkv"), VideoCodec::H264, VideoMode::Lossy, Container::Mp4, &r.out_dir()),
    ]);
    let jobs = wait_terminal(&r.engine, &ids, T).await;
    assert_done(&jobs[0]);
    assert!(probe(jobs[0].output.as_ref().unwrap()).await.audio.is_empty());
    assert_done(&jobs[1]);
    let m = probe(jobs[1].output.as_ref().unwrap()).await;
    assert_eq!(m.audio.iter().map(|a| a.codec.as_str()).collect::<Vec<_>>(), ["aac", "ac3"]);
    assert_eq!(m.audio[0].language.as_deref(), Some("zho"), "track language kept");
    assert_eq!(m.subtitles[0].codec, "mov_text");
    assert!(check_ok(&jobs[1], "streamCopy:1") && check_ok(&jobs[1], "streamCopy:2"));
}

#[tokio::test(flavor = "multi_thread")]
async fn vfr_keeps_every_frame_and_rotation_is_applied() {
    let r = rig().await;
    let ids = r.engine.enqueue(vec![
        convert(media("vfr.mkv"), VideoCodec::H264, VideoMode::Lossy, Container::Mp4, &r.out_dir()),
        convert(media("rotated.mp4"), VideoCodec::Av1, VideoMode::Lossy, Container::Mp4, &r.out_dir()),
    ]);
    let jobs = wait_terminal(&r.engine, &ids, T).await;
    assert_done(&jobs[0]);
    assert!(check_ok(&jobs[0], "frameCount"), "VFR passthrough keeps every frame");
    assert_done(&jobs[1]);
    let v = probe(jobs[1].output.as_ref().unwrap()).await.main_video().unwrap().clone();
    assert_eq!((v.width, v.height, v.rotation), (360, 640, 0));
}

#[tokio::test(flavor = "multi_thread")]
async fn hdr10_and_10bit_are_preserved() {
    let r = rig().await;
    let ids = r.engine.enqueue(vec![
        convert(media("hdr10.mkv"), VideoCodec::Av1, VideoMode::Lossy, Container::Mkv, &r.out_dir()),
        convert(media("hevc_10bit.mkv"), VideoCodec::Av1, VideoMode::Lossy, Container::Mp4, &r.out_dir()),
        convert(media("hdr10.mkv"), VideoCodec::H264, VideoMode::Lossy, Container::Mp4, &r.out_dir()),
    ]);
    let jobs = wait_terminal(&r.engine, &ids, T).await;
    assert_done(&jobs[0]);
    assert!(check_ok(&jobs[0], "hdrMetadata") && check_ok(&jobs[0], "colorTransfer"));
    assert_done(&jobs[1]);
    assert!(check_ok(&jobs[1], "pixFmt"));
    assert_eq!(probe(jobs[1].output.as_ref().unwrap()).await.main_video().unwrap().bit_depth, Some(10));
    assert_eq!(jobs[2].state, JobState::NeedsInput, "HDR → H.264 is refused, not degraded");
    assert_eq!(jobs[2].issues[0].notice.code, "hdrUnsupportedEncoder");
}

#[tokio::test(flavor = "multi_thread")]
async fn existing_outputs_and_the_source_are_never_overwritten() {
    let r = rig().await;
    let out_dir = r.out_dir();
    std::fs::create_dir_all(&out_dir).unwrap();
    let existing = out_dir.join("h264_aac_h264.mp4");
    std::fs::write(&existing, b"keep me").unwrap();
    // Source lives in the output folder and the template would recreate its exact name.
    let src = out_dir.join("clip.mp4");
    std::fs::copy(media("h264_aac.mp4"), &src).unwrap();
    let src_bytes = std::fs::read(&src).unwrap();
    let same_name = with(convert(src.clone(), VideoCodec::H264, VideoMode::Lossy, Container::Mp4, &out_dir), |s| s.output.name_template = "{name}".into());
    let skip = with(convert(media("h264_aac.mp4"), VideoCodec::H264, VideoMode::Lossy, Container::Mp4, &out_dir), |s| s.output.conflict = ConflictPolicy::Skip);
    let ids = r.engine.enqueue(vec![
        convert(media("h264_aac.mp4"), VideoCodec::H264, VideoMode::Lossy, Container::Mp4, &out_dir),
        same_name,
        skip,
    ]);
    let jobs = wait_terminal(&r.engine, &ids, T).await;
    assert_done(&jobs[0]);
    assert_eq!(jobs[0].output.as_ref().unwrap(), &out_dir.join("h264_aac_h264 (2).mp4"));
    assert_eq!(std::fs::read(&existing).unwrap(), b"keep me");
    assert_done(&jobs[1]);
    assert_eq!(jobs[1].output.as_ref().unwrap(), &out_dir.join("clip (2).mp4"));
    assert_eq!(std::fs::read(&src).unwrap(), src_bytes, "source untouched");
    assert_eq!(jobs[2].state, JobState::Cancelled);
    assert_eq!(jobs[2].error.as_ref().unwrap().notice.code, "skippedExisting");
    assert_eq!(std::fs::read(&existing).unwrap(), b"keep me");
    assert!(part_files(r.dir.path()).is_empty(), "no temp files left: {:?}", part_files(r.dir.path()));
}

#[tokio::test(flavor = "multi_thread")]
async fn cancelling_a_running_job_cleans_up_and_the_queue_continues() {
    let r = rig().await;
    let slow = with(convert(media("long_720p.mp4"), VideoCodec::Hevc, VideoMode::Lossy, Container::Mp4, &r.out_dir()), |s| s.video.speed = Speed::Slow);
    let ids = r.engine.enqueue(vec![slow, convert(media("h264_aac.mp4"), VideoCodec::H264, VideoMode::Lossy, Container::Mp4, &r.out_dir())]);
    let running = wait_until(&r.engine, &ids[0], T, |j| j.state == JobState::Encoding && j.progress > 0.01).await;
    assert!(running.stats.speed.is_some(), "real backend progress is reported");
    assert!(!part_files(&r.out_dir()).is_empty(), "encoding into an owned temp file");
    assert!(r.engine.cancel(&ids[0]));
    let jobs = wait_terminal(&r.engine, &ids, T).await;
    assert_eq!(jobs[0].state, JobState::Cancelled);
    assert!(jobs[0].temp_files.is_empty());
    assert_done(&jobs[1]);
    assert!(part_files(r.dir.path()).is_empty());
    assert!(r.engine.retry(&ids[0]), "cancelled jobs can be retried");
    assert_eq!(r.engine.job(&ids[0]).unwrap().state, JobState::Waiting);
    r.engine.cancel(&ids[0]);
}

// Random bytes can look like a decodable raw H.263 stream to FFmpeg.
fn invalid_mkv(r: &Rig) -> PathBuf {
    let path = r.dir.path().join("invalid.mkv");
    std::fs::write(&path, b"FrameEase test fixture: this file contains no media.\n").unwrap();
    path
}

#[tokio::test(flavor = "multi_thread")]
async fn corrupt_inputs_fail_individually() {
    let r = rig().await;
    let ids = r.engine.enqueue(vec![
        convert(media("corrupt_truncated.mp4"), VideoCodec::H264, VideoMode::Lossy, Container::Mp4, &r.out_dir()),
        convert(invalid_mkv(&r), VideoCodec::Av1, VideoMode::Lossy, Container::Mp4, &r.out_dir()),
        convert(r.dir.path().join("does-not-exist.mp4"), VideoCodec::Av1, VideoMode::Lossy, Container::Mp4, &r.out_dir()),
        convert(media("h264_aac.mp4"), VideoCodec::H264, VideoMode::Lossy, Container::Mp4, &r.out_dir()),
    ]);
    let jobs = wait_terminal(&r.engine, &ids, T).await;
    assert_eq!(jobs[0].state, JobState::Failed);
    assert_eq!(jobs[0].error.as_ref().unwrap().notice.code, "inputCorrupt");
    assert_eq!(jobs[1].state, JobState::Failed);
    assert_eq!(jobs[1].error.as_ref().unwrap().notice.code, "inputCorrupt");
    assert_eq!(jobs[2].error.as_ref().unwrap().notice.code, "inputMissing");
    assert_done(&jobs[3]);
}

#[cfg(unix)]
#[tokio::test(flavor = "multi_thread")]
async fn crashed_backend_fails_only_that_job() {
    let r = rig().await;
    let ids = r.engine.enqueue(vec![
        with(convert(media("long_720p.mp4"), VideoCodec::Hevc, VideoMode::Lossy, Container::Mp4, &r.out_dir()), |s| s.video.speed = Speed::Slow),
        convert(media("h264_aac.mp4"), VideoCodec::H264, VideoMode::Lossy, Container::Mp4, &r.out_dir()),
    ]);
    let j = wait_until(&r.engine, &ids[0], T, |j| j.state == JobState::Encoding && j.pid.is_some() && j.progress > 0.01).await;
    // Simulate the backend dying underneath us.
    unsafe { libc::kill(j.pid.unwrap() as i32, libc::SIGKILL) };
    let jobs = wait_terminal(&r.engine, &ids, T).await;
    assert_eq!(jobs[0].state, JobState::Failed);
    assert_eq!(jobs[0].error.as_ref().unwrap().notice.code, "backendCrashed");
    assert!(part_files(r.dir.path()).is_empty());
    assert_done(&jobs[1]);
}

#[tokio::test(flavor = "multi_thread")]
async fn missing_backend_is_reported_per_job_without_crashing() {
    let dir = tempfile::tempdir().unwrap();
    let mut ff = ffmpeg();
    ff.ffmpeg = dir.path().join("gone/ffmpeg");
    ff.ffprobe = dir.path().join("gone/ffprobe");
    let sink = std::sync::Arc::new(Collect::default());
    let engine = fe_core::engine::Engine::start(config(dir.path(), ff), capabilities().await, sink).await;
    engine.set_paused(false);
    let ids = engine.enqueue(vec![
        convert(media("h264_aac.mp4"), VideoCodec::H264, VideoMode::Lossy, Container::Mp4, &dir.path().join("o")),
        convert(media("h264_aac.mp4"), VideoCodec::Av1, VideoMode::Lossy, Container::Mp4, &dir.path().join("o")),
    ]);
    for j in wait_terminal(&engine, &ids, T).await {
        assert_eq!(j.state, JobState::Failed);
        assert_eq!(j.error.as_ref().unwrap().notice.code, "backendMissing");
    }
}

/// Regression: an open/locked results CSV used to abort the whole batch.
#[tokio::test(flavor = "multi_thread")]
async fn locked_results_csv_never_stops_the_queue() {
    let r = rig().await;
    std::fs::create_dir_all(r.data_dir()).unwrap();
    std::fs::write(r.manifest(), "\u{feff}locked by excel\r\n").unwrap();
    let lock = lock_file(&r.manifest());
    let ids = r.engine.enqueue(vec![
        convert(media("h264_aac.mp4"), VideoCodec::H264, VideoMode::Lossy, Container::Mp4, &r.out_dir()),
        convert(media("no_audio.mp4"), VideoCodec::Av1, VideoMode::Lossy, Container::Mp4, &r.out_dir()),
    ]);
    let jobs = wait_terminal(&r.engine, &ids, T).await;
    assert_done(&jobs[0]);
    assert_done(&jobs[1]);
    let st = r.engine.manifest_status();
    assert_eq!(st.pending, 2, "rows kept while the CSV is locked");
    assert!(st.last_error.is_some());
    unlock_file(&r.manifest(), lock);
    let st = r.engine.flush_manifest();
    assert_eq!(st.pending, 0);
    let text = std::fs::read_to_string(r.manifest()).unwrap();
    assert_eq!(text.matches("完成").count(), 2, "{text}");
}

#[tokio::test(flavor = "multi_thread")]
async fn parallel_jobs_are_isolated() {
    let r = rig().await;
    r.engine.set_concurrency(Concurrency::Fixed { n: 2 });
    let src = media("long_720p.mp4");
    let ids = r.engine.enqueue(vec![
        convert(src.clone(), VideoCodec::H264, VideoMode::Lossy, Container::Mp4, &r.out_dir()),
        convert(src.clone(), VideoCodec::Av1, VideoMode::Lossy, Container::Mp4, &r.out_dir()),
    ]);
    let start = std::time::Instant::now();
    let mut saw_two = false;
    while start.elapsed() < T && !saw_two {
        saw_two = r.engine.status().running == 2;
        if ids.iter().all(|id| r.engine.job(id).unwrap().state.is_terminal()) {
            break;
        }
        tokio::time::sleep(Duration::from_millis(30)).await;
    }
    assert!(saw_two, "both jobs ran at the same time");
    let jobs = wait_terminal(&r.engine, &ids, T).await;
    assert_done(&jobs[0]);
    assert_done(&jobs[1]);
    assert_ne!(jobs[0].output, jobs[1].output);
    assert_ne!(jobs[0].log_path, jobs[1].log_path);
    assert_eq!(jobs[0].plan.as_ref().unwrap().threads, Some(r.engine.caps().cpu.logical.max(4) / 2));
}

#[tokio::test(flavor = "multi_thread")]
async fn restart_recovers_unfinished_jobs_without_rerunning_finished_ones() {
    let dir = tempfile::tempdir().unwrap();
    let out_dir = dir.path().join("out");
    std::fs::create_dir_all(&out_dir).unwrap();
    // A previous session: one verified job, one interrupted mid-encode with a temp file.
    let done_out = out_dir.join("done_already.mp4");
    std::fs::write(&done_out, b"verified earlier").unwrap();
    let mut done = fe_core::job::Job::new("aaaaaaaa-0000-0000-0000-000000000001".into(), convert(media("h264_aac.mp4"), VideoCodec::H264, VideoMode::Lossy, Container::Mp4, &out_dir), 1);
    done.state = JobState::Done;
    done.output = Some(done_out.clone());
    done.finished_at = Some(42);
    let mut cut = fe_core::job::Job::new("bbbbbbbb-0000-0000-0000-000000000002".into(), convert(media("h264_aac.mp4"), VideoCodec::Av1, VideoMode::Lossy, Container::Mp4, &out_dir), 2);
    cut.state = JobState::Encoding;
    let temp = out_dir.join("h264_aac_av1.mp4.fe-bbbbbbbb.part");
    std::fs::write(&temp, b"half written").unwrap();
    cut.temp_files = vec![temp.clone()];
    let q = QueueFile { version: QUEUE_VERSION, paused: false, jobs: vec![done, cut] };
    store::save_atomic(&dir.path().join("data/queue.json"), &serde_json::to_vec(&q).unwrap()).unwrap();

    let r = {
        let sink = std::sync::Arc::new(Collect::default());
        let engine = fe_core::engine::Engine::start(config(dir.path(), ffmpeg()), capabilities().await, sink.clone()).await;
        Rig { dir, engine, sink }
    };
    let st = r.engine.status();
    assert!(st.paused, "restored queues wait for the user to resume");
    assert_eq!(st.recovered, 1);
    let cut = r.engine.job("bbbbbbbb-0000-0000-0000-000000000002").unwrap();
    assert_eq!(cut.state, JobState::Waiting);
    assert!(cut.interrupted);
    assert!(!temp.exists(), "owned temp file of the interrupted job removed");
    r.engine.set_paused(false);
    let jobs = wait_terminal(&r.engine, &["bbbbbbbb-0000-0000-0000-000000000002".to_string()], T).await;
    assert_done(&jobs[0]);
    let done = r.engine.job("aaaaaaaa-0000-0000-0000-000000000001").unwrap();
    assert_eq!((done.state, done.finished_at, done.attempts), (JobState::Done, Some(42), 0), "verified job not re-run");
    assert_eq!(std::fs::read(&done_out).unwrap(), b"verified earlier");
}

#[tokio::test(flavor = "multi_thread")]
async fn incompatible_audio_waits_for_a_decision() {
    let r = rig().await;
    let ids = r.engine.enqueue(vec![convert(media("pcm_audio.mov"), VideoCodec::H264, VideoMode::Lossy, Container::Mp4, &r.out_dir())]);
    let j = wait_terminal(&r.engine, &ids, T).await.remove(0);
    assert_eq!(j.state, JobState::NeedsInput);
    assert_eq!(j.issues[0].notice.code, "audioIncompatible");
    assert!(r.engine.resolve(&ids[0], "audioTranscode"));
    let j = wait_terminal(&r.engine, &ids, T).await.remove(0);
    assert_done(&j);
    assert_eq!(probe(j.output.as_ref().unwrap()).await.audio[0].codec, "aac");
    assert!(j.warnings.iter().any(|w| w.code == "audioTranscoded"));
}

#[tokio::test(flavor = "multi_thread")]
async fn hevc_with_conflicting_mp4_color_uses_decoded_tags_when_transcoding() {
    let r = rig().await;
    let input = r.dir.path().join("conflicting-color.mp4");
    // MP4 advertises full-range RGB, but the HEVC frames carry limited-range YUV.
    assert!(std::process::Command::new(ffmpeg().ffmpeg)
        .args(["-v", "error", "-f", "lavfi", "-i",
            "testsrc2=size=320x180:r=24:d=1,setparams=color_primaries=bt709:color_trc=bt709:colorspace=gbr:range=pc",
            "-c:v", "libx265", "-x265-params", "log-level=error:pools=2:colorprim=bt709:transfer=bt709:colormatrix=bt470bg:range=limited",
            "-movflags", "+write_colr", "-pix_fmt", "yuv420p", "-tag:v", "hvc1"])
        .arg(&input).status().unwrap().success());
    let source = probe(&input).await;
    let video = source.main_video().unwrap();
    assert_eq!(video.color_space.as_deref(), Some("gbr"));
    assert_eq!(video.color_range.as_deref(), Some("pc"));
    let spec = |codec| convert(input.clone(), codec, VideoMode::Lossy, Container::Mp4, &r.out_dir());
    let mut specs = vec![spec(VideoCodec::H264)];
    for codec in [VideoCodec::H264, VideoCodec::Hevc] {
        let encoder = format!("{}_videotoolbox", codec.probe_name());
        if capabilities().await.usable(&encoder) {
            specs.push(with(spec(codec), |s| {
                s.video.speed = Speed::Gpu;
                s.video.encoder = Some(encoder);
            }));
        }
    }
    let ids = r.engine.enqueue(specs);
    for j in wait_terminal(&r.engine, &ids, T).await {
        assert_done(&j);
        assert!(check_ok(&j, "colorSpace") && check_ok(&j, "colorRange"));
        let frames = std::process::Command::new(ffmpeg().ffprobe)
            .args(["-v", "error", "-select_streams", "v:0", "-show_entries", "frame=color_space,color_range:frame_side_data=", "-of", "json"])
            .arg(j.output.unwrap()).output().unwrap();
        let json: serde_json::Value = serde_json::from_slice(&frames.stdout).unwrap();
        let frames = json["frames"].as_array().unwrap();
        assert_eq!(frames.len(), 24);
        assert!(frames.iter().all(|f| f["color_space"] == "bt470bg" && f["color_range"] == "tv"), "{:?}", frames[0]);
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn full_range_sources_keep_their_range_and_verify() {
    // Phone apps often record full ("JPEG") range. FFmpeg names such 8-bit H.264/HEVC
    // streams yuvj420p, so a faithful output must not fail on the name alone.
    let r = rig().await;
    let mut specs = vec![
        convert(media("fullrange.mp4"), VideoCodec::H264, VideoMode::Lossy, Container::Mp4, &r.out_dir()),
        convert(media("fullrange.mp4"), VideoCodec::Hevc, VideoMode::Lossy, Container::Mkv, &r.out_dir()),
    ];
    if capabilities().await.usable("h264_videotoolbox") {
        let gpu = convert(media("fullrange.mp4"), VideoCodec::H264, VideoMode::Lossy, Container::Mp4, &r.out_dir());
        specs.push(with(gpu, |s| s.video.speed = Speed::Gpu));
    }
    let ids = r.engine.enqueue(specs);
    for j in wait_terminal(&r.engine, &ids, T).await {
        assert_done(&j);
        assert!(check_ok(&j, "pixFmt") && check_ok(&j, "colorRange"), "{:?}", j.verify);
        assert!(probe(j.output.as_ref().unwrap()).await.main_video().unwrap().full_range(), "full range kept");
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn frames_hidden_by_an_edit_list_are_not_counted_as_lost() {
    // The edit list hides 15 leading frames; players and FFmpeg skip them, so the output
    // rightly has fewer frames than the source file has video packets.
    let src = media("edit_list.mov");
    let ff = ffmpeg();
    assert_eq!(fe_core::media::count_packets(&ff.ffprobe, &src, 0).await.unwrap(), 105, "only shown frames count");
    let r = rig().await;
    let ids = r.engine.enqueue(vec![convert(src, VideoCodec::H264, VideoMode::Lossy, Container::Mp4, &r.out_dir())]);
    let j = wait_terminal(&r.engine, &ids, T).await.remove(0);
    assert_done(&j);
    assert!(check_ok(&j, "frameCount"), "{:?}", j.verify);
}

#[tokio::test(flavor = "multi_thread")]
async fn an_unfinished_download_is_flagged_and_its_readable_part_can_be_processed() {
    // The index at the front declares 10 s, but the data stops after about half of it.
    let src = media("incomplete_download.mp4");
    let m = probe(&src).await;
    let readable = m.readable_until.expect("missing data is noticed at import");
    assert!(readable > 3.0 && readable < 8.0 && m.duration.unwrap() > 9.0, "readable {readable}s of {:?}", m.duration);
    for complete in ["h264_aac.mp4", "rotated.mp4", "edit_list.mov", "pcm_audio.mov"] {
        assert_eq!(probe(&media(complete)).await.readable_until, None, "{complete} is complete");
    }

    let r = rig().await;
    let ids = r.engine.enqueue(vec![convert(src, VideoCodec::H264, VideoMode::Lossy, Container::Mp4, &r.out_dir())]);
    let j = wait_terminal(&r.engine, &ids, T).await.remove(0);
    assert_eq!(j.state, JobState::NeedsInput, "refused before encoding: {:?}", j.error);
    assert_eq!(j.issues[0].notice.code, "sourceIncomplete");
    assert!(r.engine.resolve(&ids[0], "acceptIncomplete"));
    let j = wait_terminal(&r.engine, &ids, T).await.remove(0);
    assert_done(&j);
    assert!(j.warnings.iter().any(|w| w.code == "sourceIncompleteTrimmed"));
    let out = probe(j.output.as_ref().unwrap()).await;
    assert!((out.duration.unwrap() - readable).abs() < 1.0, "output {:?}s, readable {readable}s", out.duration);
}

#[tokio::test(flavor = "multi_thread")]
async fn remux_trim_extract_and_mux() {
    let r = rig().await;
    let o = r.out_dir();
    let remux = convert(media("multi_audio.mkv"), VideoCodec::H264, VideoMode::Copy, Container::Mp4, &o);
    let kf_trim = with(convert(media("h264_aac.mp4"), VideoCodec::H264, VideoMode::Copy, Container::Mp4, &o), |s| {
        s.trim = Some(Trim { start: 2.5, end: Some(3.5) });
        s.output.name_template = "{name}_kf".into();
    });
    let precise = with(convert(media("h264_aac.mp4"), VideoCodec::H264, VideoMode::Lossy, Container::Mp4, &o), |s| {
        s.trim = Some(Trim { start: 1.0, end: Some(3.0) });
        s.output.name_template = "{name}_cut".into();
    });
    let extract_ac3 = JobSpec::Extract(ExtractSpec { audio_workspace: false, input: media("multi_audio.mkv"), stream_index: 2, output: out(&o) });
    let extract_srt = JobSpec::Extract(ExtractSpec { audio_workspace: false, input: media("multi_audio.mkv"), stream_index: 3, output: out(&o) });
    let mux = JobSpec::Mux(MuxSpec {
        main: media("no_audio.mp4"),
        keep_main_audio: true,
        keep_main_subtitles: true,
        tracks: vec![
            MuxTrack { path: media("h264_aac.mp4"), kind: TrackKind::Audio, language: Some("jpn".into()), title: Some("日本語".into()), default: true },
            MuxTrack { path: media("subs_zh.srt"), kind: TrackKind::Subtitle, language: Some("zho".into()), title: None, default: false },
        ],
        output: OutputSettings { container: Container::Mkv, ..out(&o) },
    });
    let ids = r.engine.enqueue(vec![remux, kf_trim, precise, extract_ac3, extract_srt, mux]);
    let jobs = wait_terminal(&r.engine, &ids, T).await;
    for j in &jobs {
        assert_done(j);
    }
    assert!(check_ok(&jobs[0], "streamCopy:0") && check_ok(&jobs[0], "streamCopy:2"));
    assert!(jobs[1].warnings.iter().any(|w| w.code == "keyframeTrim"));
    let kf = probe(jobs[1].output.as_ref().unwrap()).await;
    assert!((kf.duration.unwrap() - 1.5).abs() < 0.2, "{:?}", kf.duration);
    let cut = probe(jobs[2].output.as_ref().unwrap()).await;
    assert!((cut.duration.unwrap() - 2.0).abs() < 0.1, "{:?}", cut.duration);
    assert!(jobs[3].output.as_ref().unwrap().to_string_lossy().ends_with(".ac3"));
    assert!(check_ok(&jobs[3], "streamCopy:0"));
    assert!(jobs[4].output.as_ref().unwrap().to_string_lossy().ends_with(".srt"));
    let m = probe(jobs[5].output.as_ref().unwrap()).await;
    assert_eq!((m.audio.len(), m.subtitles.len()), (1, 1));
    assert_eq!(m.audio[0].language.as_deref(), Some("jpn"));
}

#[tokio::test(flavor = "multi_thread")]
async fn adding_video_does_not_resume_paused_audio() {
    let r = rig().await;
    r.engine.set_paused(true);
    let mut ids = r.engine.enqueue(vec![JobSpec::Audio(AudioSpec {
        input: media("h264_aac.mp4"), stream_index: 1, codec: AudioCodec::Aac, bitrate_kbps: 96, flac_level: None, min_savings: None, output: out(&r.out_dir()),
    })]);
    ids.extend(r.engine.enqueue(vec![convert(media("no_audio.mp4"), VideoCodec::H264, VideoMode::Lossy, Container::Mp4, &r.out_dir())]));
    tokio::time::sleep(Duration::from_millis(500)).await;
    assert!(r.engine.status().paused);
    assert!(ids.iter().all(|id| r.engine.job(id).unwrap().state == JobState::Waiting));
    r.engine.set_paused(false);
    for job in wait_terminal(&r.engine, &ids, T).await {
        assert_done(&job);
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn filtered_batch_retry_respects_pause_snapshots_and_terminal_states() {
    let r = rig().await;
    let invalid = convert(invalid_mkv(&r), VideoCodec::H264, VideoMode::Lossy, Container::Mp4, &r.out_dir());
    let good = convert(media("h264_aac.mp4"), VideoCodec::H264, VideoMode::Copy, Container::Mp4, &r.out_dir());
    let ids = r.engine.enqueue(vec![invalid.clone(), good.clone(), invalid.clone()]);
    let jobs = wait_terminal(&r.engine, &ids, T).await;
    assert_done(&jobs[1]);
    assert_eq!(jobs[0].state, JobState::Failed);
    r.engine.set_paused(true);
    let more = r.engine.enqueue(vec![good.clone(), good.clone()]);
    assert!(r.engine.cancel(&more[0]));
    assert_eq!(r.engine.retry_many(&[ids[0].clone(), ids[0].clone(), ids[1].clone(), more[0].clone(), more[1].clone(), "gone".into()]), 2);
    assert!(!r.engine.retry(&ids[0]));
    assert!(r.engine.status().paused);
    let after = r.engine.jobs();
    assert_eq!(after[0].spec, invalid);
    assert_eq!(after[3].spec, good);
    assert_eq!(after[0].state, JobState::Waiting);
    assert!(after[0].error.is_none() && after[0].finished_at.is_none());
    assert_eq!(after[2].state, JobState::Failed);
    assert_eq!(after[1], jobs[1]);
    assert_eq!(r.engine.clear_finished(), 1);
    assert!(r.engine.job(&ids[1]).is_none());
    r.engine.shutdown().await;
    // A listener can retry or clear a job on the very first terminal event.
    for job in r.sink.jobs.lock().unwrap().iter().filter(|j| j.state.is_terminal()) {
        assert!(job.finished_at.is_some(), "incomplete terminal snapshot: {:?}", job.state);
    }
    let rows = fe_core::manifest::history(&r.manifest()).unwrap();
    assert!(rows.iter().any(|row| row.source.ends_with("h264_aac.mp4") && row.status == "done"));
    assert_eq!(rows.iter().filter(|row| row.status == "failed").count(), 2);
}

#[tokio::test(flavor = "multi_thread")]
async fn clearing_on_the_first_completion_event_preserves_history() {
    use fe_core::engine::{Engine, EventSink};
    use std::sync::{Arc, OnceLock, Weak};

    #[derive(Default)]
    struct ClearOnDone {
        engine: OnceLock<Weak<Engine>>,
        cleared: OnceLock<usize>,
    }
    impl EventSink for ClearOnDone {
        fn job(&self, j: &fe_core::job::Job) {
            if j.state == JobState::Done {
                let engine = self.engine.get().unwrap().upgrade().unwrap();
                self.cleared.get_or_init(|| engine.clear_finished());
            }
        }
    }
    let dir = tempfile::tempdir().unwrap();
    let cfg = config(dir.path(), ffmpeg());
    let csv = cfg.manifest_path.clone();
    let sink = Arc::new(ClearOnDone::default());
    let engine = Arc::new(Engine::start(cfg, capabilities().await, sink.clone()).await);
    sink.engine.set(Arc::downgrade(&engine)).unwrap();
    engine.enqueue(vec![convert(media("h264_aac.mp4"), VideoCodec::H264, VideoMode::Copy, Container::Mp4, dir.path())]);
    tokio::time::timeout(T, async {
        while sink.cleared.get().is_none() {
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    }).await.unwrap();
    engine.shutdown().await;
    assert_eq!(sink.cleared.get(), Some(&1));
    assert!(engine.jobs().is_empty());
    let rows = fe_core::manifest::history(&csv).unwrap();
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].status, "done");
    assert!(Path::new(&rows[0].output).is_file());
}

#[tokio::test(flavor = "multi_thread")]
async fn paused_queue_holds_jobs_and_respects_reordering() {
    let r = rig().await;
    r.engine.set_paused(true);
    r.engine.set_concurrency(Concurrency::Fixed { n: 1 });
    let o = r.out_dir();
    let ids = r.engine.enqueue(vec![
        convert(media("h264_aac.mp4"), VideoCodec::H264, VideoMode::Lossy, Container::Mp4, &o),
        convert(media("no_audio.mp4"), VideoCodec::H264, VideoMode::Lossy, Container::Mp4, &o),
        convert(media("vfr.mkv"), VideoCodec::H264, VideoMode::Lossy, Container::Mp4, &o),
    ]);
    tokio::time::sleep(Duration::from_millis(800)).await;
    assert!(ids.iter().all(|id| r.engine.job(id).unwrap().state == JobState::Waiting));
    assert!(r.engine.move_job(&ids[2], 0));
    assert_eq!(&r.engine.status().order[0], &ids[2]);
    r.engine.set_paused(false);
    let jobs = wait_terminal(&r.engine, &ids, T).await;
    let started: Vec<i64> = jobs.iter().map(|j| j.started_at.unwrap()).collect();
    assert!(started[2] <= started[0] && started[0] <= started[1], "{started:?}");
}

/// SVT-AV1 4.1 can deadlock internally (all pipeline threads waiting on semaphores).
/// A hung backend must be detected, killed and the step retried once, without changing settings.
#[cfg(unix)]
#[tokio::test(flavor = "multi_thread")]
async fn a_hung_backend_is_killed_and_the_step_retried_once() {
    use std::os::unix::fs::PermissionsExt;
    let dir = tempfile::tempdir().unwrap();
    let real = ffmpeg();
    let mark = dir.path().join("hung-once");
    let wrapper = dir.path().join("ffmpeg-hangs-once");
    let body = format!(
        "#!/bin/sh\ncase \" $* \" in *\" -progress \"*) if [ ! -f '{m}' ]; then : > '{m}'; while true; do printf 'frame=0\\nprogress=continue\\n'; sleep 0.2; done; fi;; esac\nexec '{f}' \"$@\"\n",
        m = mark.display(),
        f = real.ffmpeg.display()
    );
    std::fs::write(&wrapper, body).unwrap();
    std::fs::set_permissions(&wrapper, std::fs::Permissions::from_mode(0o755)).unwrap();
    let mut cfg = config(dir.path(), fe_core::tools::FfmpegPaths { ffmpeg: wrapper, ffprobe: real.ffprobe.clone(), source: real.source });
    cfg.stall_limit = Some(Duration::from_secs(3));
    let engine = fe_core::engine::Engine::start(cfg, capabilities().await, std::sync::Arc::new(Collect::default())).await;
    engine.set_paused(false);
    let ids = engine.enqueue(vec![convert(media("h264_aac.mp4"), VideoCodec::H264, VideoMode::Lossy, Container::Mp4, &dir.path().join("o"))]);
    let j = wait_terminal(&engine, &ids, T).await.remove(0);
    assert!(mark.exists(), "the first attempt really hung");
    assert_done(&j);
    assert!(j.warnings.iter().any(|w| w.code == "backendHungRetried"), "{:?}", j.warnings);
    assert!(part_files(dir.path()).is_empty());
}

#[cfg(unix)]
fn lock_file(p: &Path) -> Option<std::fs::File> {
    use std::os::unix::fs::PermissionsExt;
    std::fs::set_permissions(p, std::fs::Permissions::from_mode(0o444)).unwrap();
    None
}
#[cfg(unix)]
fn unlock_file(p: &Path, _l: Option<std::fs::File>) {
    use std::os::unix::fs::PermissionsExt;
    std::fs::set_permissions(p, std::fs::Permissions::from_mode(0o644)).unwrap();
}
#[cfg(windows)]
fn lock_file(p: &Path) -> Option<std::fs::File> {
    use std::os::windows::fs::OpenOptionsExt;
    Some(std::fs::OpenOptions::new().read(true).write(true).share_mode(0).open(p).unwrap())
}
#[cfg(windows)]
fn unlock_file(_p: &Path, l: Option<std::fs::File>) {
    drop(l);
}

#[tokio::test(flavor = "multi_thread")]
async fn rife_streams_sixty_fps_and_preserves_audio() {
    if fe_core::rife::directory().is_none() {
        assert!(std::env::var_os("FRAMEEASE_REQUIRE_RIFE").is_none(), "build the RIFE worker first");
        return;
    }
    let r = rig().await;
    for rate in [RifeFps::Fps30, RifeFps::Fps60] {
        let spec = with(convert(media("rife_low.mp4"), VideoCodec::H264, VideoMode::Lossy, Container::Mp4, &r.out_dir()),
            |s| { s.video.transforms.rife = true; s.video.transforms.rife_fps = rate; });
        let ids = r.engine.enqueue(vec![spec]);
        let job = wait_terminal(&r.engine, &ids, T).await.remove(0);
        let log = std::fs::read_to_string(r.data_dir().join("logs").join(format!("{}.log", job.id))).unwrap();
        assert_eq!(job.state, JobState::Done, "{log}");
        let inferred = log.split("inferred=").nth(1).and_then(|s| s.lines().next())
            .and_then(|s| s.trim().parse::<u64>().ok()).unwrap_or(0);
        assert!(inferred > 0, "Expected interpolated frames in worker log: {log}");
        let stats = job.stats.rife.expect("worker must report completed inferences");
        assert_eq!(stats.inferred, inferred);
        assert!(stats.fps.is_finite() && stats.fps > 0.0);
        assert!((1..=4).contains(&stats.depth));
        assert!(stats.gpu || stats.depth == 1);
        let m = probe(job.output.as_ref().unwrap()).await;
        assert_eq!(m.main_video().unwrap().fps, Some(f64::from(rate.value())));
        assert!(check_ok(&job, "streamCopy:1") && check_ok(&job, "decode") && check_ok(&job, "rifeFps"));
        assert!(check_ok(&job, "frameCount"));
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn cancelling_rife_cleans_up_partial_output() {
    if fe_core::rife::directory().is_none() { return; }
    let r = rig().await;
    let spec = with(convert(media("long_720p.mp4"), VideoCodec::H264, VideoMode::Lossy, Container::Mp4, &r.out_dir()),
        |s| s.video.transforms.rife = true);
    let ids = r.engine.enqueue(vec![spec]);
    wait_until(&r.engine, &ids[0], T, |j| j.state == JobState::Encoding && j.pid.is_some()).await;
    assert!(r.engine.cancel(&ids[0]));
    assert_eq!(wait_terminal(&r.engine, &ids, T).await[0].state, JobState::Cancelled);
    assert!(part_files(r.dir.path()).is_empty());
}

#[cfg(target_os = "macos")]
#[tokio::test(flavor = "multi_thread")]
async fn rife_with_videotoolbox() {
    if fe_core::rife::directory().is_none() || !capabilities().await.usable("h264_videotoolbox") {
        return;
    }
    let r = rig().await;
    let spec = with(convert(media("rife.mp4"), VideoCodec::H264, VideoMode::Lossy, Container::Mp4, &r.out_dir()),
        |s| {
            s.video.transforms.rife = true;
            s.video.speed = Speed::Gpu;
            s.video.encoder = Some("h264_videotoolbox".into());
        });
    let ids = r.engine.enqueue(vec![spec]);
    let job = wait_terminal(&r.engine, &ids, T).await.remove(0);
    assert_done(&job);
    assert!(check_ok(&job, "rifeFps") && check_ok(&job, "frameCount"));
}

#[tokio::test(flavor = "multi_thread")]
async fn audio_comparison_decodes_aligned_bounded_pairs_and_rejects_stale_results() {
    use fe_core::trial::audio_compare;
    use tokio_util::sync::CancellationToken;
    let r = rig().await;
    let wav = r.dir.path().join("A & B.wav");
    assert!(std::process::Command::new(ffmpeg().ffmpeg)
        .args(["-v", "error", "-f", "lavfi", "-i",
            "aevalsrc=0.3*sin(2*PI*(220+t)*t)|0.2*sin(2*PI*771*t):s=44100:d=16", "-c:a", "pcm_s24le"])
        .arg(&wav).status().unwrap().success());
    let token = CancellationToken::new();
    let ff = ffmpeg();
    for codec in [AudioCodec::Flac, AudioCodec::Aac, AudioCodec::Mp3, AudioCodec::Opus] {
        let ids = r.engine.enqueue(vec![JobSpec::Audio(AudioSpec {
            input: wav.clone(), stream_index: 0, codec, bitrate_kbps: if codec.is_lossless() { 0 } else { 192 },
            flac_level: None, min_savings: None, output: out(&r.out_dir()),
        })]);
        let j = wait_terminal(&r.engine, &ids, T).await.remove(0);
        assert_done(&j);
        // 7.375 s falls between two source samples at 44.1 kHz.
        for start in [0.0_f64, 7.375] {
            let pcm = audio_compare(&ff.ffmpeg, &j, start, &token).await.unwrap();
            assert_eq!(pcm.len(), ((16.0-start).min(12.0)*48000.0) as usize * 16);
            let mut error = 0.0;
            for frame in pcm.as_chunks::<16>().0 {
                if codec.is_lossless() { assert_eq!(frame[..8], frame[8..]); }
                for ch in [0, 4] {
                    let f = |i: usize| f32::from_le_bytes(frame[i..i+4].try_into().unwrap());
                    error += f64::from(f(ch) - f(ch+8)).powi(2);
                }
            }
            let rms = (error * 8.0 / pcm.len() as f64).sqrt();
            assert!(rms < 0.025, "{codec:?} at {start}s, RMS error {rms}");
        }
        let stop = CancellationToken::new();
        stop.cancel();
        assert!(audio_compare(&ff.ffmpeg, &j, 1.0, &stop).await.is_err());
        assert!(audio_compare(&ff.ffmpeg, &j, f64::NAN, &token).await.is_err());
        std::fs::write(j.output.as_ref().unwrap(), b"changed").unwrap();
        assert!(audio_compare(&ff.ffmpeg, &j, 0.0, &token).await.is_err());
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn comparison_uses_the_selected_stream_of_a_multitrack_video() {
    let r = rig().await;
    let ids = r.engine.enqueue(vec![JobSpec::Extract(ExtractSpec {
        audio_workspace: true, input: media("multi_audio.mkv"), stream_index: 2, output: out(&r.out_dir()),
    })]);
    let j = wait_terminal(&r.engine, &ids, T).await.remove(0);
    assert_done(&j);
    for start in [0.0, 3.25] {
        let pcm = fe_core::trial::audio_compare(&ffmpeg().ffmpeg, &j, start, &tokio_util::sync::CancellationToken::new()).await.unwrap();
        let frames = pcm.as_chunks::<16>().0;
        assert!(frames.len() > 24000);
        assert!(frames.iter().any(|f| f[0..8] != [0; 8]));
        assert!(frames.iter().all(|f| f[..8] == f[8..]));
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn audio_files_and_selected_video_tracks_are_encoded_and_verified() {
    let r = rig().await;
    let wav = r.dir.path().join("音频 sample.wav");
    assert!(std::process::Command::new(ffmpeg().ffmpeg)
        .args(["-v", "error", "-f", "lavfi", "-i", "sine=duration=3:sample_rate=48000", "-ac", "2"])
        .arg(&wav).status().unwrap().success());
    let original = std::fs::read(&wav).unwrap();
    let make = |input, stream_index, codec| JobSpec::Audio(AudioSpec {
        input, stream_index, codec, bitrate_kbps: 96, flac_level: None, min_savings: None, output: out(&r.out_dir()),
    });
    for codec in [AudioCodec::Aac, AudioCodec::Mp3, AudioCodec::Opus] {
        let ids = r.engine.enqueue(vec![make(wav.clone(), 0, codec)]);
        let job = wait_terminal(&r.engine, &ids, T).await.remove(0);
        assert_done(&job);
        assert!(check_ok(&job, "decode") && check_ok(&job, "duration"));
        let m = probe(job.output.as_ref().unwrap()).await;
        assert!(m.video.is_empty() && m.audio.len() == 1 && m.size < original.len() as u64);
        assert_eq!(m.audio[0].codec, codec.probe_name());
        assert_eq!(m.audio[0].channels, 2);
    }
    assert_eq!(std::fs::read(&wav).unwrap(), original);
    let ids = r.engine.enqueue(vec![
        make(media("multi_audio.mkv"), 2, AudioCodec::Aac),
        make(media("no_audio.mp4"), 0, AudioCodec::Mp3),
    ]);
    let jobs = wait_terminal(&r.engine, &ids, T).await;
    assert_done(&jobs[0]);
    assert_eq!(jobs[1].error.as_ref().unwrap().notice.code, "audioTrackMissing");
    assert!(part_files(r.dir.path()).is_empty());
}

#[tokio::test(flavor = "multi_thread")]
async fn flac_levels_round_trip_the_same_pcm_and_keep_each_queue_snapshot() {
    let r = rig().await;
    let wav = r.dir.path().join("Stereo 24-bit.wav");
    assert!(std::process::Command::new(ffmpeg().ffmpeg)
        .args(["-v", "error", "-f", "lavfi", "-i",
               "aevalsrc=0.3*sin(2*PI*220*t)|0.2*sin(2*PI*330*t):s=48000:d=3", "-c:a", "pcm_s24le"])
        .arg(&wav).status().unwrap().success());
    let original = std::fs::read(&wav).unwrap();
    r.engine.set_paused(true);
    let make = |flac_level| JobSpec::Audio(AudioSpec {
        input: wav.clone(), stream_index: 0, codec: AudioCodec::Flac, flac_level, min_savings: None,
        bitrate_kbps: 0, output: out(&r.out_dir()),
    });
    let ids = r.engine.enqueue(vec![make(Some(5)), make(None), make(Some(12))]);
    let queue = QueueFile { version: QUEUE_VERSION, paused: true, jobs: r.engine.jobs() };
    let saved: QueueFile = serde_json::from_slice(&serde_json::to_vec(&queue).unwrap()).unwrap();
    for (job, level) in saved.jobs.iter().zip([5, 8, 12]) {
        assert_eq!(job.spec, make(Some(level)));
    }
    r.engine.set_paused(false);
    let jobs = wait_terminal(&r.engine, &ids, T).await;
    for (job, level) in jobs.iter().zip([5, 8, 12]) {
        assert_done(job);
        assert_eq!(job.plan.as_ref().unwrap().quality, Some(format!("lossless:level={level}")));
        assert!(check_ok(job, "audioSamples") && check_ok(job, "decode"));
        let result = probe(job.output.as_ref().unwrap()).await;
        let track = &result.audio[0];
        assert_eq!(track.codec, "flac");
        assert_eq!((track.sample_rate, track.channels, track.bits_per_sample), (Some(48000), 2, Some(24)));
        println!("FLAC level {level}: {} -> {} bytes, verified", original.len(), result.size);
    }
    assert_eq!(std::fs::read(&wav).unwrap(), original);
    assert!(part_files(r.dir.path()).is_empty());
}

#[tokio::test(flavor = "multi_thread")]
async fn lossless_audio_preserves_samples_channels_and_selected_stream() {
    let r = rig().await;
    let make = |input, stream_index, codec| JobSpec::Audio(AudioSpec {
        input, stream_index, codec, bitrate_kbps: 0, flac_level: None, min_savings: None, output: out(&r.out_dir()),
    });
    for (pcm, channels, codec, ext) in [
        ("pcm_s16le", "2", AudioCodec::Flac, "flac"),
        ("pcm_s24le", "6", AudioCodec::Flac, "flac"),
        ("pcm_s24le", "2", AudioCodec::Alac, "m4a"),
        ("pcm_f32le", "2", AudioCodec::Wavpack, "wv"),
        ("pcm_s32le", "2", AudioCodec::Wavpack, "wv"),
    ] {
        let wav = r.dir.path().join(format!("音频 {pcm}-{channels}.wav"));
        assert!(std::process::Command::new(ffmpeg().ffmpeg)
            .args(["-v", "error", "-f", "lavfi", "-i", "anoisesrc=duration=1:sample_rate=44100:seed=12345",
                   "-ac", channels, "-c:a", pcm]).arg(&wav).status().unwrap().success());
        let original = std::fs::read(&wav).unwrap();
        let ids = r.engine.enqueue(vec![make(wav.clone(), 0, codec)]);
        let job = wait_terminal(&r.engine, &ids, T).await.remove(0);
        assert_done(&job);
        let plan = job.plan.as_ref().unwrap();
        assert!(plan.lossless && plan.est_size.is_none());
        assert!(check_ok(&job, "audioSamples") && check_ok(&job, "decode"));
        let output = job.output.unwrap();
        assert!(output.to_string_lossy().ends_with(&format!("_{}.{ext}", codec.probe_name())));
        let result = probe(&output).await;
        assert_eq!(result.audio[0].channels.to_string(), channels);
        assert_eq!(result.audio[0].sample_rate, Some(44100));
        assert_eq!(result.audio[0].codec, codec.probe_name());
        assert_eq!(std::fs::read(&wav).unwrap(), original);
    }

    let ids = r.engine.enqueue(vec![
        make(media("multi_audio.mkv"), 2, AudioCodec::Wavpack),
        make(r.dir.path().join("音频 pcm_f32le-2.wav"), 0, AudioCodec::Flac),
    ]);
    let jobs = wait_terminal(&r.engine, &ids, T).await;
    assert_done(&jobs[0]);
    assert!(check_ok(&jobs[0], "audioSamples"));
    assert_eq!(jobs[1].error.as_ref().unwrap().notice.code, "audioNeedsWavPack");
    assert!(jobs[1].output.is_none());
    assert!(part_files(r.dir.path()).is_empty());
}

#[tokio::test]
async fn lossless_audio_rejects_different_samples_even_if_format_matches() {
    use fe_core::plan::{PlanEnv, plan_audio_file};
    use fe_core::verify::{VerifyCtx, verify};

    let dir = tempfile::tempdir().unwrap();
    let ff = ffmpeg();
    let input = dir.path().join("source.wav");
    let output = dir.path().join("other.flac");
    for (path, hz) in [(&input, 440), (&output, 880)] {
        assert!(std::process::Command::new(&ff.ffmpeg)
            .args(["-v", "error", "-f", "lavfi", "-i", &format!("sine=frequency={hz}:duration=1")])
            .arg(path).status().unwrap().success());
    }
    let source = probe(&input).await;
    let spec = AudioSpec {
        input, stream_index: 0, codec: AudioCodec::Flac, bitrate_kbps: 0, flac_level: None, min_savings: None, output: out(dir.path()),
    };
    let plan = plan_audio_file(&spec, &source, &PlanEnv {
        caps: &capabilities().await, threads: 1, temp_output: &output, work_dir: dir.path(), keyframes: None,
    }).unwrap();
    let report = verify(&plan.expected, &VerifyCtx {
        ffmpeg: &ff.ffmpeg, ffprobe: &ff.ffprobe, source: &source, inputs: &[spec.input], output: &output,
        work_dir: dir.path(), log_path: None, cancel: &tokio_util::sync::CancellationToken::new(),
    }, |_| {}).await.unwrap();
    assert!(!report.ok);
    let failed: Vec<_> = report.checks.iter().filter(|c| !c.ok).map(|c| c.name.as_str()).collect();
    assert_eq!(failed, ["audioSamples"]);
}

#[tokio::test(flavor = "multi_thread")]
async fn savings_guard_checks_verified_bytes_without_touching_originals_or_other_modes() {
    let r = rig().await;
    let source = media("h264_aac.mp4");
    let original = std::fs::read(&source).unwrap();
    let job = |mode, min, level| with(convert(source.clone(), VideoCodec::H264, mode, Container::Mp4, &r.out_dir()), |s| {
        s.video.hw_decode = false;
        s.video.min_savings = min;
        s.video.level = level;
    });
    let ids = r.engine.enqueue(vec![
        job(VideoMode::Lossy, Some(99), 25),
        job(VideoMode::Lossy, None, 25),
        job(VideoMode::Copy, Some(99), 50),
        with(job(VideoMode::Lossy, Some(10), 100), |s| s.video.rate = RateControl::Bitrate { kbps: 160, two_pass: false }),
        with(job(VideoMode::Lossy, Some(99), 25), |s| s.trim = Some(Trim { start: 0.5, end: Some(2.0) })),
    ]);
    let jobs = wait_terminal(&r.engine, &ids, T).await;
    let skipped = &jobs[0];
    assert_eq!(skipped.state, JobState::Skipped);
    assert!(skipped.output.is_none() && skipped.planned_output.is_none() && skipped.error.is_none());
    assert!(check_ok(skipped, "decode") && skipped.verify.as_ref().unwrap().ok);
    assert!(skipped.warnings.iter().any(|w| w.code == "savingsNotMet"));
    for j in &jobs[1..] { assert_done(j); }
    assert_eq!(r.engine.status().failed, 0);
    assert_eq!(std::fs::read(&source).unwrap(), original);
    assert_eq!(walk(&r.out_dir()).len(), 4);
    assert!(part_files(r.dir.path()).is_empty());
    r.engine.shutdown().await;
    assert!(std::fs::read_to_string(r.manifest()).unwrap().contains("已跳过"));
    assert_eq!(r.engine.clear_finished(), 5);
}

#[tokio::test(flavor = "multi_thread")]
async fn hardware_failure_can_fall_back_once_and_still_verify_every_stream() {
    // Advertise a vendor that cannot exist on this OS to induce a real
    // encoder-open failure even on CI runners without a GPU.
    let r = rig().await;
    let gpu = if cfg!(target_os = "macos") { "h264_nvenc" } else { "h264_videotoolbox" };
    let mut caps = capabilities().await;
    caps.encoders.retain(|e| e.name != gpu);
    caps.encoders.push(fe_core::caps::EncoderCaps {
        name: gpu.into(), hardware: true, usable: true, quality_mode: true, pix_fmts: vec!["yuv420p".into()], error: None,
    });
    r.engine.set_caps(caps);
    let job = |retry| with(convert(media("h264_aac.mp4"), VideoCodec::H264, VideoMode::Lossy, Container::Mp4, &r.out_dir()), |s| {
        s.video.encoder = Some(gpu.into());
        s.video.speed = Speed::Gpu;
        s.video.cpu_retry = retry;
        s.video.rate = RateControl::Native { value: 30.0 };
    });
    let ids = r.engine.enqueue(vec![job(true), job(false)]);
    let jobs = wait_terminal(&r.engine, &ids, T).await;
    assert_done(&jobs[0]);
    assert_eq!(jobs[0].attempts, 2);
    assert_eq!(jobs[0].plan.as_ref().unwrap().encoder.as_deref(), Some("libx264"));
    assert!(jobs[0].gpu_failure.is_some());
    assert!(check_ok(&jobs[0], "decode") && check_ok(&jobs[0], "streamCopy:1"));
    let JobSpec::Convert { settings, .. } = &jobs[0].spec else { panic!() };
    assert_eq!(settings.video.rate, RateControl::Level);
    assert!(!settings.video.hw_decode);
    assert_eq!(jobs[1].state, JobState::Failed);
    assert_eq!(jobs[1].attempts, 1);
    wait_until(&r.engine, &ids[1], T, |j| j.can_retry_cpu).await;
    assert!(r.engine.resolve(&ids[1], "retryCpu"));
    let retried = wait_terminal(&r.engine, &ids[1..], T).await.remove(0);
    assert_done(&retried);
    assert_eq!(retried.attempts, 2);
    assert!(!retried.can_retry_cpu);
    assert!(!r.engine.resolve(&ids[1], "retryCpu"));
    assert!(part_files(r.dir.path()).is_empty());
}

#[cfg(unix)]
#[tokio::test(flavor = "multi_thread")]
async fn bad_hardware_output_is_discarded_before_reencoding_and_verifying_on_cpu() {
    use std::os::unix::fs::PermissionsExt;
    use std::sync::Arc;

    let dir = tempfile::tempdir().unwrap();
    let mut ff = ffmpeg();
    let wrapper = dir.path().join("simulate-bad-video");
    // Simulate a GPU which reports success but produces the wrong dimensions.
    // All probes, comparisons, verification and the CPU retry use real FFmpeg.
    std::os::unix::fs::symlink(&ff.ffmpeg, dir.path().join("real-ffmpeg")).unwrap();
    std::os::unix::fs::symlink(media("h264_aac.mp4"), dir.path().join("test.mp4")).unwrap();
    std::fs::write(&wrapper, r#"#!/bin/sh
here=$(dirname "$0")
case " $* " in
  *" h264_videotoolbox "*)
    for last in "$@"; do :; done
    exec "$here/real-ffmpeg" -v error -n -i "$here/test.mp4" -vf scale=320:180 -c:v libx264 -c:a copy -f mp4 "$last"
    ;;
  *) exec "$here/real-ffmpeg" "$@" ;;
esac
"#).unwrap();
    std::fs::set_permissions(&wrapper, std::fs::Permissions::from_mode(0o755)).unwrap();
    ff.ffmpeg = wrapper;
    let mut caps = capabilities().await;
    caps.encoders.retain(|e| e.name != "h264_videotoolbox");
    caps.encoders.push(fe_core::caps::EncoderCaps {
        name: "h264_videotoolbox".into(), hardware: true, usable: true, quality_mode: true,
        pix_fmts: vec!["yuv420p".into()], error: None,
    });
    let engine = fe_core::engine::Engine::start(config(dir.path(), ff), caps, Arc::new(Collect::default())).await;
    let output_dir = dir.path().join("out");
    let spec = with(convert(media("h264_aac.mp4"), VideoCodec::H264, VideoMode::Lossy, Container::Mp4, &output_dir), |s| {
        s.video.encoder = Some("h264_videotoolbox".into());
        s.video.cpu_retry = true;
    });
    let ids = engine.enqueue(vec![spec]);
    let j = wait_terminal(&engine, &ids, T).await.remove(0);
    assert_done(&j);
    let previous = j.gpu_failure.as_ref().unwrap();
    assert_eq!(previous.stage, JobState::Verifying);
    assert!(previous.notice.params["checks"].contains("dimensions"));
    assert_eq!(j.attempts, 2);
    assert!(check_ok(&j, "dimensions") && check_ok(&j, "decode") && check_ok(&j, "streamCopy:1"));
    assert_eq!(walk(&output_dir).len(), 1);
    engine.shutdown().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn previous_queue_files_stay_opt_in_and_offer_manual_recovery_after_restart() {
    use fe_core::job::{Job, JobError, Notice, PlanSummary};
    let dir = tempfile::tempdir().unwrap();
    let spec = convert(media("h264_aac.mp4"), VideoCodec::H264, VideoMode::Lossy, Container::Mp4, &dir.path().join("out"));
    let mut failed = Job::new("12345678-0000-0000-0000-000000000000".into(), spec, 1);
    failed.state = JobState::Failed;
    failed.attempts = 1;
    failed.plan = Some(PlanSummary { hw: true, encoder: Some("h264_videotoolbox".into()), ..Default::default() });
    failed.error = Some(JobError {
        notice: Notice::new("verifyFailed").with("checks", "decode"),
        stage: JobState::Verifying,
        detail: None,
    });
    let id = failed.id.clone();
    let mut old = serde_json::to_value(QueueFile { version: QUEUE_VERSION, paused: true, jobs: vec![failed] }).unwrap();
    let old_job = &mut old["jobs"][0];
    for field in ["gpuFailure", "canRetryCpu"] {
        old_job.as_object_mut().unwrap().remove(field).unwrap();
    }
    for field in ["cpuRetry", "minSavings"] {
        old_job["spec"]["settings"]["video"].as_object_mut().unwrap().remove(field).unwrap();
    }
    store::save_atomic(&dir.path().join("data/queue.json"), &serde_json::to_vec(&old).unwrap()).unwrap();
    let engine = fe_core::engine::Engine::start(config(dir.path(), ffmpeg()), capabilities().await,
        std::sync::Arc::new(Collect::default())).await;
    let loaded = engine.job(&id).unwrap();
    assert_eq!(loaded.state, JobState::Failed);
    assert!(loaded.can_retry_cpu);
    let JobSpec::Convert {settings, ..} = loaded.spec else {panic!()};
    assert!(!settings.video.cpu_retry && settings.video.min_savings.is_none());
    assert!(engine.resolve(&id, "retryCpu"));
    assert!(engine.status().paused);
    assert_eq!(engine.job(&id).unwrap().state, JobState::Waiting);
    engine.shutdown().await;
    let engine = fe_core::engine::Engine::start(config(dir.path(), ffmpeg()), capabilities().await,
        std::sync::Arc::new(Collect::default())).await;
    assert!(engine.status().paused);
    assert!(engine.job(&id).unwrap().gpu_failure.is_some());
    engine.set_paused(false);
    let j = wait_terminal(&engine, &[id], T).await.remove(0);
    assert_done(&j);
    assert_eq!(j.attempts, 2);
    assert!(check_ok(&j, "decode"));
    engine.shutdown().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn audio_batch_guards_outputs_and_remembers_only_unchanged_successes() {
    let r = rig().await;
    let wav = r.dir.path().join("studio.wav");
    assert!(std::process::Command::new(ffmpeg().ffmpeg)
        .args(["-v", "error", "-f", "lavfi", "-i", "sine=duration=2:sample_rate=48000"])
        .arg(&wav).status().unwrap().success());
    let original = std::fs::read(&wav).unwrap();
    let out_dir = r.out_dir();
    let batch = |min, level| JobSpec::Audio(AudioSpec {
        input: wav.clone(), stream_index: 0, codec: AudioCodec::Flac, bitrate_kbps: 0,
        flac_level: Some(level), min_savings: Some(min),
        output: OutputSettings { relative_dir: Some("Album/第一辑".into()), ..out(&out_dir) },
    });
    let default = batch(0, 8);
    r.engine.set_paused(true);
    let ids = r.engine.enqueue_batch(vec![default.clone(), batch(99, 8), batch(0, 5), default.clone()], true);
    assert!(ids[3].is_none());
    assert_eq!(r.engine.enqueue_batch(vec![default.clone()], true), [None]);
    r.engine.set_paused(false);
    let jobs = wait_terminal(&r.engine, &ids.into_iter().flatten().collect::<Vec<_>>(), T).await;
    assert!(jobs.iter().all(|j| j.created_at == jobs[0].created_at));
    assert_done(&jobs[0]);
    assert_done(&jobs[2]);
    assert_eq!(jobs[1].state, JobState::Skipped);
    assert!(check_ok(&jobs[1], "audioSamples") && jobs[1].output.is_none());
    let output = jobs[0].output.as_ref().unwrap();
    assert_eq!(output.parent().unwrap(), r.out_dir().join("Album/第一辑"));
    assert_eq!(std::fs::read(&wav).unwrap(), original);
    assert_eq!(r.engine.enqueue_batch(vec![default.clone()], true), [None]);
    assert!(part_files(r.dir.path()).is_empty());
    r.engine.shutdown().await;
    let r = rig_in(r.dir).await;
    r.engine.set_paused(true);
    assert_eq!(r.engine.enqueue_batch(vec![default.clone()], true), [None]);
    std::fs::remove_file(output).unwrap();
    assert_ne!(r.engine.enqueue_batch(vec![default], true)[0], None);
    std::fs::write(wav.clone(), [&original[..], &[0]].concat()).unwrap();
    assert_ne!(r.engine.enqueue_batch(vec![batch(0, 5)], true)[0], None);
}

#[tokio::test(flavor = "multi_thread")]
async fn audio_savings_never_compares_an_extracted_track_to_the_whole_movie() {
    let r = rig().await;
    let ids = r.engine.enqueue(vec![JobSpec::Audio(AudioSpec {
        input: media("h264_aac.mp4"), stream_index: 1, codec: AudioCodec::Aac, bitrate_kbps: 96,
        flac_level: None, min_savings: Some(99), output: out(&r.out_dir()),
    })]);
    assert_done(&wait_terminal(&r.engine, &ids, T).await[0]);
}
