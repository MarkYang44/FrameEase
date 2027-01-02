[English](README.md) | 简体中文

<img src="src-tauri/icons/128x128@2x.png" alt="FrameEase 应用图标" width="104">

# FrameEase

面向 **macOS 和 Windows** 的本地视频与音频压缩工具，基于 FFmpeg。

批量压缩、片段试压、视频截取和轨道整理集中在同一个桌面应用中。原文件保持不变，输出通过校验后才标记为完成。

[![Build](https://github.com/MarkYang44/FrameEase/actions/workflows/build.yml/badge.svg)](https://github.com/MarkYang44/FrameEase/actions/workflows/build.yml)
![macOS and Windows](https://img.shields.io/badge/platform-macOS%20%7C%20Windows-555)
[![MIT License](https://img.shields.io/badge/license-MIT-3457D5)](LICENSE)

[下载 v0.2.3](https://github.com/MarkYang44/FrameEase/releases/tag/v0.2.3) · [快速开始](#快速开始) · [开发](#开发) · [文档](#文档)

## 概览

FrameEase 将 H.264、HEVC、AV1 和 FFV1 处理流程与持久化批量队列结合。用户明确选择有损压缩、经过校验的无损重编码或流复制；不支持的组合会显示原因和可用的修正选项。

界面分别适配 macOS 和 Windows，支持英文与简体中文、深浅色主题、键盘操作及减少动态效果。在**设置 → 外观 → 减少透明度**中可切换到实色面板和菜单。视频处理在本机完成。

## 界面预览

以下为当前界面的浏览器预览，使用合成队列数据，仅展示布局与语言支持，不代表编码性能，也不是原生窗口截图。

<table>
  <tr>
    <td width="50%"><strong>批量转码</strong><br><a href="docs/screenshots/en/convert.png"><img src="docs/screenshots/en/convert.png" alt="英文深色转码队列与输出设置" width="600"></a></td>
    <td width="50%"><strong>设置与编码能力</strong><br><a href="docs/screenshots/en/settings.png"><img src="docs/screenshots/en/settings.png" alt="英文设置页、编码器和无损自检结果" width="600"></a></td>
  </tr>
</table>

## 核心功能

| 工作流 | 功能 |
| --- | --- |
| **压缩与转码** | H.264、HEVC、AV1；质量预设、编码器原生质量值、目标码率或体积，以及支持时的两遍编码。 |
| **逐文件推荐** | 在选定的 CPU 或 GPU 模式下，用可用编码器对相同片段各试压三档画质。查看估计体积和最低片段得分，勾选要应用的文件。 |
| **音频压缩** | 将文件或文件夹拖入「音频」，也可从视频中选择音轨。有损压缩支持 AAC（M4A）、MP3 和 Opus，码率可选 64–320 kbps，多声道会混合为立体声。 |
| **对比试听** | 点击已校验音频任务的耳机按钮，在相同进度切换原音轨与输出音轨。每次可载入最长 12 秒的 48 kHz 立体声片段。 |
| **无损音频** | 16 位、24 位整数音频可选 FLAC 或 Apple 无损（M4A），32 位整数或浮点音频可选 WavPack。保存前校验采样率、声道和解码后的采样值。无损导出可能使文件变大，无法恢复已损失的音质。 |
| **FLAC 压缩等级** | 在 **音频 → 无损压缩 → FLAC** 中选择标准（5）、**高压缩（8，默认）** 或极限压缩（12）。三档保留相同的采样值。更高等级通常更耗时，文件可能略小。每个任务保留入队时的等级。 |
| **智能音频** | 按音轨推荐格式，用相同片段试压三档 FLAC。校验通过后，可只保存达到最低节省比例的文件。 |
| **AI 补帧** | 在有损压缩中勾选 **RIFE AI 补帧**，选择 30 或 60 fps（默认）。支持单遍编码，输入需为逐行、有限范围的 8 位 SDR YUV 4:2:0 视频。自动识别重复帧，检测到切镜时不跨镜头合成。GPU 并发根据显存与实测速率动态调节。队列显示每秒实际生成的新帧数。建议先试压检查运动伪影。 |
| **无损重编码** | 仅开放通过自检的编码器与像素格式组合，完成后逐帧比对解码像素；FFV1 使用 MKV 存档。 |
| **流复制** | 不重编码地更换容器或选择轨道，通过数据哈希校验复制轨道。 |
| **试压** | 手选画面或在前、中、后三处取样。对比画面和实测分数，估算整片体积与编码耗时，也可以实测三个画质档位。 |
| **视频处理保护** | 可设定最低节省比例，也可以在符合条件的 GPU 任务失败后自动用 CPU 重试一次。两项默认关闭。 |
| **截取与轨道工具** | 基于关键帧的快速截取、重编码精确截取，音频与字幕合并、单轨提取。 |
| **批量队列** | 文件、文件夹、拖放、可选递归扫描、独立设置快照、排序、暂停、取消、重试和重启恢复。 |
| **查找任务** | 按文件、路径或编码器搜索，按状态筛选。批量重试可见的失败项，切换到「已取消」后也能批量重试取消项。清空队列后仍可查阅本机 CSV 中最近的 500 条结果。 |
| **信息与预设** | 详细媒体信息、复制文本报告、内置预设及自定义预设导入导出。 |

输出先写入临时文件，校验后以不覆盖方式提交。中断任务从头重新处理；单个任务失败或结果 CSV 被占用不会阻断整个队列。

硬件编码与解码仅在实际运行测试通过后启用。可用编码器和滤镜取决于 FFmpeg 构建及硬件。

## 安装与兼容性

安装包位于 [GitHub Releases](https://github.com/MarkYang44/FrameEase/releases/latest)，每个版本附带 `SHA256SUMS.txt` 校验文件。开发构建仍可在成功的 [GitHub Actions 运行](https://github.com/MarkYang44/FrameEase/actions/workflows/build.yml)中下载。

| 平台 | 可用性与验证状态 |
| --- | --- |
| **macOS · Apple Silicon** | 已在本机开发与测试；CI 生成 `.app` 和 `.dmg`。最低系统版本由随包 FFmpeg 依赖决定，本机打包配置目前要求 macOS 26.0+。 |
| **Windows 10/11 · x64** | Windows CI 已通过核心测试及 NSIS/MSI 打包；实体 Windows 桌面验证仍待完成。需要 WebView2，缺失时安装程序提供安装入口。 |
| **macOS · Intel** | 当前 CI 不提供安装包，尚未实机验证；从源码构建需要兼容的 Intel 版 FFmpeg。 |

Windows 免安装版下载 `FrameEase_<版本>_windows-x64-portable.zip`，**完整解压**后双击 **FrameEase.exe**。请保留程序旁的 `ffmpeg` 文件夹。ZIP 已包含 FFmpeg 及其 DLL，使用系统已有的 WebView2 Runtime；设置和队列仍保存在当前用户的应用数据目录，与安装版一致。详见[免安装包说明](docs/WINDOWS_PORTABLE.txt)。

macOS 打开 DMG 后将 FrameEase 拖入 Applications；Windows 使用 `.exe` 安装到当前用户，或使用 `.msi` 按机器安装。使用 bundle 配置构建的安装包包含 FFmpeg。

应用外壳配置的 macOS 下限为 11.0，**不代表附带较新 FFmpeg 的安装包支持此版本**。CI 会依据随包可执行文件声明实际下限。详见[测试与平台说明](docs/TESTING.md)。

### 首次启动

安装包未使用付费开发者证书签名。macOS 首次启动被拦截后，可在“系统设置 → 隐私与安全性”中选择“仍要打开”；Windows SmartScreen 可能提供“更多信息 → 仍要运行”。未安装 WebView2 的 Windows 电脑需要联网安装该运行时。

## 快速开始

1. 启动 FrameEase，等待检测 FFmpeg 与编码能力。
2. 添加视频、文件夹，或将其拖入窗口。
3. 在右侧选择输出编码、处理方式、画质及保存位置。
4. 处理兼容性提示；批量运行前可先“试压”一小段对比效果。
5. 点击“开始处理”，校验完成后打开结果或在文件夹中显示。

选择 **暂停全部** 后，新加入的视频和音频任务会等待你点击 **继续全部**。点击队列顶部的 **需确认** 或 **失败** 可跳转到第一项对应任务。试压时切换文件或片段会清除上次的对比结果。

在 **设置 → 外观 → 语言** 切换中英文。“截取”“封装”“信息”分别提供其他工具。

| 快捷键 | 操作 |
| --- | --- |
| `⌘/Ctrl + O` | 在转码或音频页添加文件 |
| `⌘/Ctrl + Shift + O` | 添加文件夹 |
| `⌘/Ctrl + ,` | 打开设置 |
| `⌘/Ctrl + Enter` | 在转码或音频页开始处理 |

### 批量压缩音频库

1. 进入 **音频**，勾选 **包含子文件夹** 后添加文件夹。选择 **自定义文件夹** 并勾选 **保留文件夹结构**，即可在输出位置重建导入的文件夹及其子目录。单独添加的文件直接放到输出目录。
2. 选择 **智能推荐**。常见的整数 PCM 和 Apple 无损音轨会推荐 FLAC，32 位整数或浮点 PCM 会推荐 WavPack。单独的 MP3、AAC、FLAC 和 WavPack 文件保留原件，不另存副本。视频里的压缩音轨可以直接提取。
3. 点击 **FLAC 试压**。每条符合条件的音轨均匀取 10 段，每段 3 秒，30 秒以内整段试压。三档使用相同样本，可按单条或整批对比预计体积、节省比例和样本编码耗时。应用档位不会改变已入队的任务。
4. 为单轨音频设置 **最低节省比例**。智能推荐初次启用时默认 0%，跳过变大的文件。设为 5% 时，校验通过且比原件至少小 5% 才保存。提取音轨时不与整个视频比较大小。重启后保留音频设置与输出位置。

**跳过重复项** 在导入时比较文件内容。加入队列时还会检查同一来源、相同设置的任务。已完成任务只有在校验通过、源文件和输出文件的大小及修改时间均未变化时才会被复用。取消勾选可重新处理。清除队列记录后不再复用。

各队列按任务数显示总进度，有足够数据时估算剩余时间。累计节省只汇总可比较且校验通过的结果。程序会保留原件，因此这里显示的是新旧文件的体积差，并非磁盘新增的可用空间。

### 选择画质

在 **试压** 中选择 **手选片段** 检查复杂场景，或选择 **分段试压**，将 5、10 或 20 秒平均分配给前、中、后三段。短视频直接试压全片。指定目标体积或码率时，按整片的音视频码率预算估算体积。恒定质量模式按样片大小估算。耗时不含校验。

**智能推荐** 会用所选文件实测三个画质档位。在每段 VMAF 均达到 93 的档位中，优先选择预估体积最小的档位。VMAF 不可用时改用 SSIM 0.96。三个档位都不达标时会提示最接近的结果。可先对比画面，再应用到全部待处理文件。已排队的任务保持不变。推荐仅适用于按画质控制的有损 SDR 转码，需关闭裁切、旋转、改帧率、RIFE 和字幕烧录。

### 只保存符合要求的结果

- 视频的 **最低节省比例** 启用时预设为 10%，设为 0% 可跳过变大的文件。转码并校验通过后比较实际大小，未达标时只清理本次临时输出。适用于整片有损视频转码，不含补帧和不完整的源文件。
- 硬件编码或视频校验失败时，符合条件的任务可以选择 **改用 CPU 重试**，也可提前开启一次自动重试。任务会保留原失败原因，使用相同编码格式的软件编码器从头处理并重新校验。

## 处理限制

- 有损编码可能增大体积，并引入代际损失。无损重编码通常明显增大体积，也不能恢复源文件已经丢失的细节。
- 未实现 HDR→SDR 色调映射；不支持的 HDR 组合会被拒绝。杜比视界重编码需确认丢失动态元数据，Profile 5 不支持。
- 文字字幕烧录需要 libass。编码器、硬件加速、滤镜和指标的可用性随 FFmpeg 构建而异。
- 快速截取从关键帧开始；中断任务不支持从中间帧续编。
- SVT-AV1 在高并发下可能停滞；线程限制、停滞检测和一次自动重试能缓解，但不能消除上游问题。

## 隐私

音视频均在本机处理。桌面版默认每天向 GitHub 查询一次[最新正式版](https://github.com/MarkYang44/FrameEase/releases/latest)，不发送媒体、文件名或任务信息。可在 **设置 → 软件更新** 关闭自动检查或手动查询。只有点击下载按钮才会开始下载。

队列、设置、预览、日志和结果 CSV 保存在本地；报告与日志可能包含文件路径及媒体元数据。

## 开发

需要 **Node.js 22.12+**、**Rust 1.89+** 和 FFmpeg/ffprobe。原生构建还需 macOS 的 Xcode Command Line Tools，或 Windows 的 MSVC Build Tools 与 WebView2。

```bash
npm ci
npm run app:dev
```

后端查找顺序：自定义目录 → 随包资源 → 可执行文件旁的便携目录 → 系统 PATH。可在设置中更换后端。

```bash
npm test                 # 翻译与格式化回归
npm run typecheck
npm run build
npm run core:test        # Rust 测试，使用 FFmpeg 合成素材
npx playwright install chromium
npm run test:ui          # 浏览器布局与语言回归
```

浏览器测试使用带明确标识的模拟预览，不验证编码正确性。`npm run dev` 启动同一预览。`npm run app:dev:bridge` 启动可选调试桥接，通过 `http://localhost:1420/?bridge` 驱动真实调试后端；发布构建不包含此功能。

<details>
<summary>构建桌面安装包</summary>

macOS，先准备兼容的 FFmpeg：

```bash
npm run ffmpeg:bundle
python3 scripts/build-rife.py
npm run app:build
```

Windows PowerShell：

```powershell
pwsh ./scripts/fetch-ffmpeg-windows.ps1
python scripts/build-rife.py  # VS 2022 x64 Native Tools
$env:STATIC_VCRUNTIME = "true"
npm run app:build
npm run windows:portable
```

产物位于 `target/release/bundle/`。打包时请确保 macOS 最低版本与附带依赖一致。

推送与应用版本一致的 `v*` 标签后，工作流会构建双平台安装包和 Windows 免安装 ZIP、验证免安装包启动并检查安装包内容，并附带 SHA-256 校验和及 `docs/releases/<tag>.md` 发布说明。

图标原图为 `assets/app-icon.png`，运行 `npm run icons` 可重新生成桌面 PNG、ICNS、ICO 与 Windows 磁贴资源。

</details>

## 文档

| 文档 | 内容 |
| --- | --- |
| [架构](docs/ARCHITECTURE.md) | Rust 引擎、命令桥接、界面职责和输出安全 |
| [测试](docs/TESTING.md) | 测试命令、历史结果、平台验证及限制 |
| [第三方许可](docs/THIRD_PARTY_LICENSES.md) | FFmpeg 及随包依赖的许可说明 |

## 许可

FrameEase 源码采用 [MIT](LICENSE) 许可。FFmpeg 及其库遵循各自许可；启用 GPL 组件的随包构建按相应条款分发。详见[第三方许可](docs/THIRD_PARTY_LICENSES.md)。
