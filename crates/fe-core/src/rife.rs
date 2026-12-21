//! One decoder -> persistent RIFE worker -> regular FrameEase encoder.
//! Pipes provide backpressure and bound memory independently of video length.
use crate::{process, tools};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use tokio::process::Child;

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
            .stderr(stderr())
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
