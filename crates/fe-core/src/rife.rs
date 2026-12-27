//! One decoder -> persistent RIFE worker -> regular FrameEase encoder.
//! Pipes provide backpressure and bound memory independently of video length.
use crate::{process, tools};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use tokio::process::Child;

#[derive(Debug, Clone, Copy, PartialEq, serde::Serialize, serde::Deserialize)]
pub struct Stats {
    pub inferred: u64,
    pub fps: f64,
    pub depth: u8,
    pub gpu: bool,
}

impl Stats {
    pub(crate) fn parse(line: &str) -> Option<Self> {
        let mut fields = line.strip_prefix("FE_RIFE ")?.split_whitespace();
        let inferred = fields.next()?.parse().ok()?;
        let fps: f64 = fields.next()?.parse().ok()?;
        let depth = fields.next()?.parse().ok()?;
        let gpu = match fields.next()? { "0" => false, "1" => true, _ => return None };
        (fps.is_finite() && fps >= 0.0 && (1..=4).contains(&depth) && fields.next().is_none())
            .then_some(Self { inferred, fps, depth, gpu })
    }
}

#[cfg(test)]
#[test]
fn worker_telemetry_is_distinct_from_target_fps_and_encoder_progress() {
    let s = Stats::parse("FE_RIFE 123 5.625 2 1\r\n").unwrap();
    assert_eq!((s.inferred, s.fps, s.depth, s.gpu), (123, 5.625, 2, true));
    assert_eq!(Stats::parse("FE_RIFE 0 0 1 0").unwrap().inferred, 0);
    for invalid in ["RIFE model loaded", "FE_RIFE 1 NaN 2 1", "FE_RIFE 1 -1 2 1",
                    "FE_RIFE 3 0 5 1", "FE_RIFE 1 9 0 0", "FE_RIFE 2 0 1 2"] {
        assert_eq!(Stats::parse(invalid), None);
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct Input {
    pub decode: Vec<String>,
    pub width: u32,
    pub height: u32,
}

pub fn directory() -> Option<PathBuf> {
    let exe = std::env::current_exe().ok()?;
    let parent = exe.parent()?;
    let mut dirs = vec![parent.join("ffmpeg/rife")];
    #[cfg(target_os = "macos")]
    dirs.push(parent.join("../Resources/ffmpeg/rife"));
    #[cfg(debug_assertions)]
    dirs.push(Path::new(env!("CARGO_MANIFEST_DIR")).join("../../src-tauri/resources/ffmpeg/rife"));
    dirs.into_iter().find(|p| {
        p.join(tools::exe_name("frameease-rife")).is_file()
            && p.join("rife-v4.6/flownet.param").is_file()
            && p.join("rife-v4.6/flownet.bin").is_file()
    })
}

fn pipe(child: &mut Child) -> std::io::Result<Stdio> {
    child
        .stdout
        .take()
        .ok_or_else(|| std::io::Error::other("missing frame pipe"))?
        .try_into()
}

impl Input {
    pub fn start(
        &self,
        ffmpeg: &Path,
        log: Option<&std::fs::File>,
    ) -> std::io::Result<(Child, Child, Stdio)> {
        let dir =
            directory().ok_or_else(|| std::io::Error::other("RIFE worker or model missing"))?;
        let stderr = || {
            log.and_then(|f| f.try_clone().ok())
                .map(Stdio::from)
                .unwrap_or_else(Stdio::inherit)
        };
        let mut decoder = process::command(ffmpeg)
            .args(&self.decode)
            .stdout(Stdio::piped())
            .stderr(stderr())
            .spawn()?;
        let mut worker = process::command(&dir.join(tools::exe_name("frameease-rife")))
            .current_dir(&dir)
            .env("MVK_CONFIG_LOG_LEVEL", "1")
            .args([self.width.to_string(), self.height.to_string()])
            .stdin(pipe(&mut decoder)?)
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()?;
        #[cfg(windows)]
        {
            process::win_job::adopt(&decoder);
            process::win_job::adopt(&worker);
        }
        let frames = pipe(&mut worker)?;
        Ok((decoder, worker, frames))
    }
}
