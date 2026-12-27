//! Decode evenly spaced sections once. Each level gets the same PCM and an
//! independent clock. Only the audio payload grows with duration, not tags.
use super::{TrialError, run_sample};
use crate::caps::Capabilities;
use crate::job::Notice;
use crate::media::{MediaInfo, ff_path};
use crate::plan;
use crate::settings::AudioCodec;
use crate::tools::FfmpegPaths;
use serde::Serialize;
use std::fs;
use std::io::{self, Read, Seek, SeekFrom};
use std::path::Path;
use std::time::Instant;
use tokio_util::sync::CancellationToken;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FlacTrial {
    pub segments: usize,
    pub sample_secs: f64,
    pub levels: Vec<FlacLevel>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FlacLevel {
    pub level: u8,
    pub bytes: u64,
    pub encode_secs: f64,
    pub est_full_bytes: u64,
}

impl From<io::Error> for TrialError {
    fn from(e: io::Error) -> Self { Self::Failed(e.to_string()) }
}

// STREAMINFO contains the exact sample rate and decoded sample count. Walk
// metadata blocks to count padding once, even for quiet or very long tracks.
fn measure(path: &Path) -> io::Result<(u64, u64, f64)> {
    let mut file = io::BufReader::new(fs::File::open(path)?);
    let bytes = file.get_ref().metadata()?.len();
    let mut head = [0; 26];
    file.read_exact(&mut head)?;
    let packed = u64::from_be_bytes(head[18..26].try_into().unwrap());
    let rate = packed >> 44;
    let samples = packed & ((1 << 36) - 1);
    if &head[..4] != b"fLaC" || rate == 0 || samples == 0 { return Err(io::ErrorKind::InvalidData.into()); }
    file.seek(SeekFrom::Start(4))?;
    loop {
        let mut block = [0; 4];
        file.read_exact(&mut block)?;
        file.seek_relative(i64::from(u32::from_be_bytes(block) & 0x00ff_ffff))?;
        if block[0] & 0x80 != 0 { break; }
    }
    let header = file.stream_position()?;
    if header >= bytes { return Err(io::ErrorKind::InvalidData.into()); }
    Ok((bytes, header, samples as f64 / rate as f64))
}

pub async fn flac(
    ff: &FfmpegPaths, caps: &Capabilities, media: &MediaInfo, index: u32, root: &Path,
    cancel: &CancellationToken, mut progress: impl FnMut(usize),
) -> Result<FlacTrial, TrialError> {
    let reject = |code| TrialError::Rejected(Notice::new(code));
    let track = media.audio.iter().find(|a| a.index == index).ok_or_else(|| reject("audioTrackMissing"))?;
    plan::check_audio(track, AudioCodec::Flac, caps).map_err(TrialError::Rejected)?;
    let total = track.duration.or(media.duration).filter(|n| n.is_finite() && *n > 0.0)
        .ok_or_else(|| reject("audioDurationUnknown"))?;
    let segments = if total > 30.0 { 10 } else { 1 };
    let dir = root.join(uuid::Uuid::new_v4().to_string());
    fs::create_dir(&dir)?;
    let result = async {
        let pcm = ff_path(&dir.join("sample.wav"));
        let mut args = plan::head();
        args.extend(["-xerror".into(), "-abort_on".into(), "empty_output_stream".into()]);
        let mut filters = String::new();
        let mut pads = String::new();
        for i in 0..segments {
            if segments > 1 {
                let start = (i as f64 + 0.5) * total / segments as f64 - 1.5;
                args.extend(["-ss".into(), format!("{start:.6}"), "-t".into(), "3".into()]);
                filters.push_str(&format!("[{i}:{index}]asetpts=PTS-STARTPTS[p{i}];"));
                pads.push_str(&format!("[p{i}]"));
            }
            args.extend(["-i".into(), ff_path(&media.path)]);
        }
        if segments == 1 {
            args.extend(["-map".into(), format!("0:{index}")]);
        } else {
            args.extend(["-filter_complex".into(), format!("{filters}{pads}concat=n={segments}:v=0:a=1[out]"),
                         "-map".into(), "[out]".into()]);
        }
        let wide = track.bits_per_sample.is_some_and(|n| n > 16)
            || track.sample_fmt.as_deref().is_some_and(|f| f.starts_with("s32"));
        let codec = if wide { "pcm_s24le" } else { "pcm_s16le" };
        args.extend(["-map_metadata".into(), "-1".into(), "-t".into(), "30".into(), "-c:a".into(), codec.into(), pcm.clone()]);
        run_sample(ff, &args, None, &dir, cancel).await?;

        let out = dir.join("level.flac");
        let mut result = FlacTrial { segments, sample_secs: 0.0, levels: vec![] };
        for level in [5, 8, 12] {
            let mut args = plan::head();
            args.extend(["-xerror".into(), "-i".into(), pcm.clone(), "-c:a".into(), "flac".into(),
                         "-compression_level".into(), level.to_string(), ff_path(&out)]);
            let clock = Instant::now();
            run_sample(ff, &args, None, &dir, cancel).await?;
            let encode_secs = clock.elapsed().as_secs_f64();
            let (bytes, header, seconds) = measure(&out)?;
            if seconds < total.min(30.0) * 0.95 { return Err(reject("audioSampleShort")); }
            result.sample_secs = seconds;
            let scale = if segments == 1 { 1.0 } else { total / seconds };
            let est_full_bytes = (header as f64 + (bytes - header) as f64 * scale).round() as u64;
            result.levels.push(FlacLevel { level, bytes, encode_secs, est_full_bytes });
            fs::remove_file(&out)?;
            progress(result.levels.len());
        }
        Ok(result)
    }.await;
    fs::remove_dir_all(dir)?;
    result
}
