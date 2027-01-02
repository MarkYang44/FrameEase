English | [简体中文](README.zh-CN.md)

<img src="src-tauri/icons/128x128@2x.png" alt="FrameEase app icon" width="104">

# FrameEase

A local video and audio compression toolkit for **macOS and Windows**, powered by FFmpeg.

Compress a batch, compare a short trial, trim a clip, or reorganize tracks. FrameEase keeps source files intact and checks outputs before marking jobs complete.

[![Build](https://github.com/MarkYang44/FrameEase/actions/workflows/build.yml/badge.svg)](https://github.com/MarkYang44/FrameEase/actions/workflows/build.yml)
![macOS and Windows](https://img.shields.io/badge/platform-macOS%20%7C%20Windows-555)
[![MIT License](https://img.shields.io/badge/license-MIT-3457D5)](LICENSE)

[Download v0.2.3](https://github.com/MarkYang44/FrameEase/releases/tag/v0.2.3) · [Quick start](#quick-start) · [Development](#development) · [Documentation](#documentation)

## Overview

FrameEase combines H.264, HEVC, AV1, and FFV1 workflows with a persistent batch queue. Choose lossy compression, verified lossless re-encoding, or stream copy. FrameEase suggests fixes for incompatible settings.

The interface adapts to macOS and Windows, with English and Simplified Chinese, light and dark themes, keyboard controls, and reduced motion. For solid panels and menus, turn on **Settings → Appearance → Reduce transparency**. Video processing runs on your computer.

## Screenshots

Browser previews use synthetic queue data to show the interface and language options.

<table>
  <tr>
    <td width="50%"><strong>Batch conversion</strong><br><a href="docs/screenshots/en/convert.png"><img src="docs/screenshots/en/convert.png" alt="English conversion queue and output settings in dark mode" width="600"></a></td>
    <td width="50%"><strong>Settings and capabilities</strong><br><a href="docs/screenshots/en/settings.png"><img src="docs/screenshots/en/settings.png" alt="English settings with detected encoders and lossless self-test results" width="600"></a></td>
  </tr>
</table>

## Core features

| Workflow | What it does |
| --- | --- |
| **Compress and convert** | H.264, HEVC, and AV1; presets, encoder-specific quality values, target bitrate or file size, and two-pass encoding where supported. |
| **Per-file suggestions** | Test three quality levels on the same scenes with each available codec in the selected CPU or GPU mode. Review estimated size and the weakest sample score, then apply only the checked rows. |
| **Audio compression** | Drop files or folders into **Audio** or select a soundtrack from a video. Choose AAC (M4A), MP3 or Opus at 64–320 kbps for lossy stereo output. |
| **Compare audio** | In a verified audio job, click the headphones. Switch between the source track and output at the same playback position. Load up to 12 seconds at a time in 48 kHz stereo. |
| **Lossless audio** | Choose FLAC or Apple Lossless (M4A) for 16-bit or 24-bit integer audio, or WavPack for 32-bit and floating-point sources. FrameEase checks decoded samples, sample rate and channels before saving. Lossless export can increase file size and cannot restore lost detail. |
| **FLAC levels** | Under **Audio → Lossless → FLAC**, choose Standard (5), **High (8, default)** or Max (12). All preserve the same samples. Higher levels generally take longer and may save a little more space. Each queued file keeps its level. |
| **Smart audio** | Choose an output per track, compare three FLAC levels on the same samples and keep only verified files that meet your savings goal. |
| **AI interpolation** | In lossy mode, select **RIFE AI interpolation** and choose 30 or 60 fps (default). Use single-pass encoding with progressive, limited-range 8-bit SDR YUV 4:2:0 footage. The worker uses RIFE v4.6, detects repeated frames and avoids blending across detected cuts. GPU concurrency adjusts to available memory and measured throughput. The queue reports newly generated frames per second. Preview fast motion for artifacts before queuing. |
| **Lossless encoding** | Enable only encoder/pixel-format combinations that pass self-tests, then compare every decoded output frame with the source. FFV1 archival output uses MKV. |
| **Stream copy** | Remux or select tracks without re-encoding. Copied tracks are checked by their data hashes. |
| **Trial encode** | Pick a scene or sample three parts of the video. Compare frames and measured quality, estimate total size and encode time, or try three quality presets. |
| **Video safeguards** | Set a minimum space saving for verified outputs or let eligible GPU jobs retry once on the CPU. Both options start off. |
| **Trim and manage tracks** | Keyframe-based fast trimming or precise re-encoded trimming; merge audio/subtitles and extract individual tracks. |
| **Batch queue** | Files, folders, drag and drop, optional recursive scanning, per-job settings, reordering, pause, cancel, retry, and restart recovery. |
| **Find jobs** | Search by file, path or encoder and filter by status. Retry visible failures together. Select Cancelled to retry cancelled jobs. History shows up to 500 recent entries from the local results log, even after clearing completed jobs. |
| **Inspect and reuse** | Detailed media information, copyable reports, built-in presets, and custom preset import/export. |

Output files are written to temporary paths, verified, and committed without overwriting existing files. Interrupted jobs restart from the beginning. A failed job or an occupied results CSV does not stop the rest of the queue.

Hardware encoding and decoding are enabled only after runtime tests. Available codecs and filters depend on your FFmpeg build and hardware.

## Installation and compatibility

Download the installers from [GitHub Releases](https://github.com/MarkYang44/FrameEase/releases/latest). Each release includes `SHA256SUMS.txt` for integrity checks. Development build artifacts are also available from successful [GitHub Actions runs](https://github.com/MarkYang44/FrameEase/actions/workflows/build.yml).

| Platform | Availability and validation |
| --- | --- |
| **macOS · Apple Silicon** | Developed and tested locally; CI builds `.app` and `.dmg` packages. The minimum macOS version depends on the bundled FFmpeg libraries. The local bundle configuration currently requires macOS 26.0+. |
| **Windows 10/11 · x64** | NSIS/MSI packaging and core tests have passed on Windows CI. Physical Windows desktop validation remains pending. WebView2 is required; the installer offers setup if it is missing. |
| **macOS · Intel** | No packaged build in the current CI workflow; native validation remains pending. A compatible Intel FFmpeg distribution is needed for source builds. |

For Windows without a FrameEase installation, download `FrameEase_<version>_windows-x64-portable.zip`, extract the **entire** archive, and double-click **FrameEase.exe**. Keep the `ffmpeg` folder beside it. The ZIP includes FFmpeg and its DLLs, but uses the system WebView2 Runtime. Settings and queues stay in the current user's application-data folder, as with the installed version. [Portable instructions](docs/WINDOWS_PORTABLE.txt).

On macOS, open the DMG and copy FrameEase to Applications. On Windows, run the `.exe` installer for a current-user installation, or use `.msi` for a per-machine installation. The installers include FFmpeg when built with the bundle configuration.

The shell's configured macOS floor is 11.0; this is **not** a compatibility promise for packages with newer FFmpeg dependencies. CI derives its package floor from the bundled executable. See [testing and platform notes](docs/TESTING.md).

### First launch

Packages are not signed with a paid developer certificate. On macOS, after the first blocked launch, use **System Settings → Privacy & Security → Open Anyway**. On Windows, SmartScreen may offer **More info → Run anyway**. Windows installations without WebView2 require an internet connection to install that runtime.

## Quick start

1. Open FrameEase and let it detect FFmpeg and supported encoders.
2. Add videos or a folder, or drop them into the window.
3. Choose the output codec, processing mode, quality, and destination on the right.
4. Resolve any compatibility notices. Use **Trial encode** to compare a short segment before committing to a batch.
5. Click **Start processing**. Open or reveal results after verification finishes.

**Pause all** holds new video and audio jobs until you choose **Resume all**. Click **Needs input** or **Failed** in the queue header to jump to the first affected file. Changing files or segments in **Trial encode** clears the previous comparison.

Switch language at **Settings → Appearance → Language**. Use **Trim**, **Tracks**, and **Info** for the other tools.

| Shortcut | Action |
| --- | --- |
| `⌘/Ctrl + O` | Add files in Convert or Audio |
| `⌘/Ctrl + Shift + O` | Add a folder |
| `⌘/Ctrl + ,` | Open settings |
| `⌘/Ctrl + Enter` | Start staged files in Convert or Audio |

### Compressing an audio library

1. Open **Audio** and enable **Include subfolders** before adding a folder. Pick a **Custom folder** and enable **Preserve folder structure** to recreate the imported folder and its subfolders. Files picked individually go straight to the destination.
2. Choose **Smart**. FrameEase suggests FLAC for compatible integer PCM and Apple Lossless tracks, and WavPack for 32-bit integer or float PCM. It leaves standalone MP3, AAC, FLAC and WavPack files alone. Compressed soundtracks in videos can be copied without re-encoding.
3. Select **FLAC trial** to compare Levels 5, 8 and 12 on eligible tracks. Each level encodes the same ten evenly spaced 3-second samples, or the full track up to 30 seconds. Compare estimated sizes and sample encoding times per track or across the batch. Applying a level only affects future jobs.
4. Set **Minimum savings** for single-track audio. Smart starts at 0% to skip larger files. At 5%, a verified file must be at least 5% smaller. Extracted tracks are never compared with the size of a movie. The app remembers the audio settings and destination when you reopen it.

**Skip duplicates** compares file contents on import. It also checks for matching jobs in the queue. A completed job counts only if verification passed and the source and output still match their recorded sizes and modification times. Turn this option off to repeat an export. Removing a job clears that record.

Each queue shows progress by job count, estimated time remaining when enough data is available, and net size changes for comparable verified results. Originals stay in place, so the size difference describes the exports and does not increase free disk space.

### Picking a quality setting

In **Trial encode**, use **Single** for a difficult scene or **Sampled** to spread 5, 10 or 20 seconds across the beginning, middle and end. Short clips use their full length. Size and bitrate targets use the full job’s video and audio budget to estimate file size. Quality-based estimates depend on the scenes sampled. Time estimates exclude verification.

**Suggest** tests three quality presets on the selected file. It picks the smallest estimate that scores at least 93 VMAF in every sample, falling back to 0.96 SSIM when VMAF is unavailable. If none qualify, it flags the closest match. Review the frames before applying the setting to all staged files. Queued jobs keep their settings. Suggestions are available for lossy SDR quality modes without cropping, rotation, frame-rate changes, RIFE or burned-in subtitles.

### Keeping useful results

- For video, **Minimum savings** starts at 10% when enabled. Set it to 0% to skip larger outputs. FrameEase checks the actual file size after verification and discards only its temporary output when the goal is missed. This applies to full-length lossy video conversions, excluding RIFE and incomplete sources.
- For eligible hardware encoding or video verification failures, choose **Retry on CPU** or enable one automatic retry. This restarts the job with the same codec in software, retains the original error and runs verification again.

## Processing limits

- Lossy encoding can produce larger files and adds generation loss. Lossless re-encoding usually increases size and cannot restore detail already lost.
- HDR-to-SDR tone mapping is not implemented. Unsupported HDR combinations are rejected; re-encoding Dolby Vision removes dynamic metadata after confirmation, and Profile 5 is rejected.
- Text subtitle burn-in requires libass. Codec, hardware, filter, and metric availability varies by FFmpeg build.
- Fast trimming starts at a keyframe. Interrupted jobs do not resume from an intermediate frame.
- SVT-AV1 can stall under high parallel load. FrameEase limits threads, detects stalled processes, and retries once; this does not eliminate the upstream issue.

## Privacy

FrameEase processes video and audio locally. By default the desktop app checks the [latest stable GitHub release](https://github.com/MarkYang44/FrameEase/releases/latest) daily. It sends no media, filenames or job details. Turn this off under **Settings → Software updates** or check manually. Downloads start only when you choose a package.

Queue state, settings, previews, logs, and the results CSV are stored locally. Reports and logs can contain file paths and media metadata.

## Development

Use **Node.js 22.12+**, **Rust 1.89+**, and FFmpeg/ffprobe. Native builds also need Xcode Command Line Tools on macOS or MSVC Build Tools and WebView2 on Windows.

```bash
npm ci
npm run app:dev
```

FFmpeg lookup order: custom folder → bundled resources → portable folder beside the executable → system PATH. Select another backend in Settings when needed.

```bash
npm test                 # Translation and formatting regressions
npm run typecheck
npm run build
npm run core:test        # Rust tests with synthetic FFmpeg media
npx playwright install chromium
npm run test:ui          # Browser layout and localization regressions
```

Browser tests use the labeled preview with synthetic data; they do not verify video encoding. `npm run dev` opens the same preview. The optional debug bridge, started with `npm run app:dev:bridge`, connects `http://localhost:1420/?bridge` to the actual debug backend; release builds exclude it.

<details>
<summary>Build desktop packages</summary>

macOS, with a compatible FFmpeg installation:

```bash
npm run ffmpeg:bundle
python3 scripts/build-rife.py
npm run app:build
```

Windows, in PowerShell:

```powershell
pwsh ./scripts/fetch-ffmpeg-windows.ps1
python scripts/build-rife.py  # VS 2022 x64 Native Tools
$env:STATIC_VCRUNTIME = "true"
npm run app:build
npm run windows:portable
```

Packages are written to `target/release/bundle/`. Ensure the declared macOS minimum matches the libraries you bundle.

Pushing a matching `v*` version tag runs both platform builds, checks the Windows installers, and publishes the installers and Windows no-install ZIP with SHA-256 checksums and `docs/releases/<tag>.md` as the release notes.

The icon source is `assets/app-icon.png`. Run `npm run icons` to regenerate desktop PNG, ICNS, ICO, and Windows tile assets with Tauri.

</details>

## Documentation

The detailed engineering documents are currently primarily in Chinese.

| Document | Contents |
| --- | --- |
| [Architecture](docs/ARCHITECTURE.md) | Rust engine, command bridge, UI responsibilities, and output safety |
| [Testing](docs/TESTING.md) | Test commands, recorded results, platform validation, and limitations |
| [Third-party licenses](docs/THIRD_PARTY_LICENSES.md) | FFmpeg and bundled dependency notices |

## License

FrameEase source code is licensed under [MIT](LICENSE). FFmpeg and its libraries retain their own licenses; bundled GPL-enabled builds are distributed under their applicable terms. See [third-party notices](docs/THIRD_PARTY_LICENSES.md).
