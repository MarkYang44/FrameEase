import type { Page } from "@playwright/test";
import type { MediaInfo } from "../../src/lib/types";

// Chromium inherits Reduce Transparency from macOS. Playwright's emulateMedia
// doesn't expose it, so set all four preferences together on the test page.
export async function appearance(page: Page, still = false) {
  const cdp = await page.context().newCDPSession(page);
  const apply = ({ solid = false, contrast = false, forced = false, motion = !still } = {}) =>
    cdp.send("Emulation.setEmulatedMedia", { features: [
      { name: "prefers-reduced-transparency", value: solid ? "reduce" : "no-preference" },
      { name: "prefers-contrast", value: contrast ? "more" : "no-preference" },
      { name: "forced-colors", value: forced ? "active" : "none" },
      { name: "prefers-reduced-motion", value: motion ? "no-preference" : "reduce" },
    ] });
  await apply();
  return apply;
}

// Navigation updates the view before React installs its drop handler.
// Never deliver the fixture to the previous page while effects flush.
export async function switchDropTarget(page: Page, click: () => Promise<void>) {
  const previous = await page.evaluateHandle(() => window.__fe.getState().dropHandler);
  try {
    await click();
    await page.waitForFunction(old => {
      const handler = window.__fe.getState().dropHandler;
      return !!handler && handler !== old;
    }, previous);
  } finally {
    await previous.dispose();
  }
}

export function sampleMedia(): MediaInfo {
  return {
    path: "/samples/input.mp4", size: 123456, formatName: "mov,mp4", formatLongName: "MP4",
    duration: 30, startTime: 0, bitRate: 1000000, attachments: 0, dataStreams: 0, chapters: 1, tags: {},
    video: [{
      index: 0, codec: "h264", codecLong: "H.264", profile: "High", level: 41,
      width: 1920, height: 1080, sar: "1:1", dar: "16:9", pixFmt: "yuv420p", bitDepth: 8,
      chroma: "420", alpha: false, rgb: false, colorRange: "tv", colorSpace: "bt709",
      colorTransfer: "bt709", colorPrimaries: "bt709", hdr: "sdr", masteringDisplay: null,
      contentLight: null, dolbyVision: null, rotation: 0, rFrameRate: null, avgFrameRate: null,
      fps: 30, vfr: false, fieldOrder: "progressive", interlaced: false, nbFrames: 900,
      duration: 30, bitRate: 800000, attachedPic: false, default: true, language: null, title: null,
    }],
    audio: [{ index: 1, codec: "aac", codecLong: "AAC", profile: "LC", channels: 2,
      channelLayout: "stereo", sampleRate: 48000, sampleFmt: "fltp", bitRate: 192000,
      duration: 30, language: "eng", title: "Studio voice", default: true }],
    subtitles: [{ index: 2, codec: "mov_text", language: "eng", title: "Captions", default: true, forced: false, bitmap: false }],
  };
}

export async function loadSample(page: Page) {
  const media = sampleMedia();
  await page.evaluate(async (media) => {
    const url = performance.getEntriesByType("resource").map((r) => r.name).find((url) => new URL(url).pathname === "/src/lib/api.ts");
    const { api } = await import(url!);
    api.probeFiles = async (paths: string[]) => paths.map((path) => ({ path, info: { ...media, path }, error: null }));
    api.keyframes = async () => [0, 10, 20];
    api.history = async () => ["Studio 01.mov", "Workshop.wav", "Vlog 02.mp4"].map((name,i) => ({
      source: "/samples/" + name, time: "2026-01-10 09:0" + (5 - i), encoder: i === 1 ? "flac" : "libx265",
      status: i === 2 ? "failed" : "done", error: i === 2 ? "Invalid input" : "", elapsed: 12, params: i === 1 ? "Level 8" : "CRF 25",
      output: i === 2 ? "" : i ? "/samples/out/Workshop.flac" : "/samples/out/Studio 01.mp4", outputSize: i === 2 ? null : 8154210,
    }));
    api.retryMany = async (ids: string[]) => {
      sessionStorage.setItem("retry-many", JSON.stringify(ids));
      return ids.length;
    };
    api.audioCompare = async (id: string, start: number) => {
      sessionStorage.setItem("compare", JSON.stringify({ id, start }));
      return new ArrayBuffer(48000 * 12 * 16);
    };
    // Generated colour bars make a missing image or a broken wipe visible.
    const canvas = document.createElement("canvas");
    canvas.width = 640;
    canvas.height = 360;
    const ctx = canvas.getContext("2d")!;
    ["#edeef2","#f8cf70","#69ccdc","#71c597","#d178a1","#de746a","#576fbc","#3c475e"].forEach((color, i) => {
      ctx.fillStyle = color;
      ctx.fillRect(i * 80, 0, 80, 300);
      ctx.fillStyle = `hsl(0, 0%, ${i * 14}%)`;
      ctx.fillRect(i * 80, 300, 80, 60);
    });
    const original = canvas.toDataURL();
    const encoded = canvas.toDataURL("image/jpeg", 0.4);
    api.extractFrame = async (_path: string, _time: number, _size: number, tag: string) => tag === "trial" ? encoded : original;
    api.trialRun = async ({mode, start, duration, requestId}: {mode:string; start:number; duration:number; requestId:number}) => {
      sessionStorage.setItem("trial-request", JSON.stringify({mode, start, duration, requestId}));
      const span = mode === "single" ? duration : duration / 3;
      const samples = (mode === "single" ? [start] : [5,15,25].map(t => t - span / 2)).map((time, i) => ({
        output: "/samples/trial-" + i + ".mp4", start: time, duration: span, bytes: 9_000,
        encodeSecs: 1.23, vmaf: 94 + i, ssim: 0.98, psnr: 39.1,
      }));
      const total = samples.length;
      const video = window.__fe.getState().settings!.video;
      const gpu = video.speed === "gpu";
      const best = video.codec === "hevc" ? 70 : 75;
      const estimate = video.rate.kind === "targetSize" ? Math.round(video.rate.megabytes * 999_600) : 81_000;
      return {
        ...samples[0], samples, segmentSecs: duration, encodeSecs: 1.23 * total, speed: 2.71,
        bytes: Math.round(estimate * duration / 30), sourceSegmentBytes: 41_152, estFullBytes: estimate, estEncodeSecs: 11.1,
        sizeFromBitrate: video.rate.kind === "bitrate" || video.rate.kind === "targetSize",
        summary: {lossless: false, video: "hevc", encoder: "libx265"}, warnings: [], vmaf: 95,
        recommendation: mode === "recommend" || mode === "smart" ? {
          level: 50, metric: "VMAF", threshold: 93, qualityMet: true,
          candidates: [25, 50, 75].map((level,i) => ({
            level, encoder: "libx265", quality: gpu && mode !== "smart" ? "q:" + Math.round(best - level * 0.3) : "crf:" + (19.5+i*3.5),
            estFullBytes: 121_000 - 40_000*i, estEncodeSecs: 12.1-i, score: [96.411,94,89.7][i],
          })),
        } : null,
      };
    };
  }, media);
  return media;
}

export async function simulateMissedGoal(page: Page) {
  await page.evaluate(async () => {
    const url = performance.getEntriesByType("resource").map(r => r.name).find(u => new URL(u).pathname === "/src/lib/api.ts");
    const {api} = await import(url!);
    const run = api.trialRun;
    api.trialRun = async (args: unknown) => {
      const result = await run(args);
      result.recommendation.qualityMet = false;
      result.recommendation.level = 25;
      result.estFullBytes = 150_000;
      result.vmaf = 91;
      for (const c of result.recommendation.candidates) {
        c.score -= 6;
        c.estFullBytes += 29_000;
      }
      return result;
    };
    api.extractFrame = async () => { throw new Error("no frame"); };
  });
}

export async function showRecoveryJobs(page: Page) {
  await page.evaluate(async () => {
    const url = performance.getEntriesByType("resource").map(r => r.name).find(u => new URL(u).pathname === "/src/lib/api.ts");
    const { api } = await import(url!);
    api.resolve = async (id: string, fix: string) => {
      sessionStorage.setItem("recovery", id + "/" + fix);
      return true;
    };
    const state = window.__fe.getState();
    const done = Object.values(state.jobs).find(j => j.state === "done")!;
    const error = { code: "verifyFailed", params: { checks: "decode", encoder: "h264_videotoolbox" }, stage: "verifying" as const, detail: "Invalid data" };
    const source = { ...done, output: null, plannedOutput: null, outputSize: null };
    const spec = structuredClone(done.spec);
    if (spec.kind !== "convert") throw new Error("Expected a video job");
    spec.settings.video.codec = "h264";
    spec.settings.video.speed = "gpu";
    window.__fe.setState({
      jobs: { ...state.jobs,
        gpu: { ...source, spec, id: "gpu", name: "Workshop 01.mp4", state: "failed", canRetryCpu: true, error, verify: null, plan: { ...done.plan!, hw: true, encoder: "h264_videotoolbox", quality: "q:70", video: "h264" } },
        skip: { ...source, id: "skip", name: "Workshop 02.mp4", state: "skipped", warnings: [{code:"savingsNotMet", params:{min:"10",bytes:"470000000"}}] },
        recovered: { ...done, spec, id: "recovered", name: "Workshop 03.mp4", output: "/samples/Workshop 03_h264.mp4",
          plan: { ...done.plan!, encoder: "libx264", quality: "crf:23", video: "h264" }, attempts: 2, gpuFailure: error },
      },
      order: ["gpu", "skip", "recovered", ...state.order],
    });
  });
}

export async function stagePcm(page: Page, paths = ["/samples/studio.wav"]) {
  await page.evaluate(async paths => {
    const url = performance.getEntriesByType("resource").map(r => r.name).find(u => new URL(u).pathname === "/src/lib/api.ts");
    const { api } = await import(url!);
    const probe = api.probeFiles;
    api.probeFiles = async (inputs: string[]) => inputs.map(path => ({
      path, info: { path, duration: 2, size: 1728000, audio: [
        { index: 0, codec: "pcm_s24le", sampleFmt: "s32", bitsPerSample: 24, channels: 6, sampleRate: 48000 },
      ] },
    }));
    try {
      await window.__fe.getState().dropHandler?.(paths);
    } finally {
      api.probeFiles = probe;
    }
  }, paths);
}

// Keep all sample jobs in the browser's mock store. No desktop bridge or files.
export async function captureAudioJobs(page: Page) {
  await page.evaluate(async () => {
    const url = performance.getEntriesByType("resource").map(r => r.name).find(u => new URL(u).pathname === "/src/lib/api.ts");
    const { api } = await import(url!);
    let nextId = 0;
    api.enqueue = async (specs: import("../../src/lib/types").JobSpec[]) => {
      const state = window.__fe.getState();
      const done = Object.values(state.jobs).find(j => j.state === "done")!;
      const jobs = { ...state.jobs };
      const ids = specs.map(spec => {
        if (spec.kind !== "audio") throw Error("Expected an audio export");
        const id = "sample-audio-" + nextId++;
        const name = spec.input.split("/").pop()!;
        const ext = { wavpack: "wv", flac: "flac", alac: "m4a", aac: "m4a", opus: "opus", mp3: "mp3" };
        const output = "/samples/out/" + name.split(".")[0] + "." + ext[spec.codec];
        jobs[id] = {
          ...done, id, spec, name, output, plannedOutput: output, source: null, elapsedMs: 2400,
          outputSize: 5300000, plan: null, logPath: null,
          verify: { ok: true, checks: [{ name: "audioSamples", ok: true, expected: "PCM SHA-256", actual: "identical" }] },
        };
        return id;
      });
      window.__fe.setState({ jobs, order: [...state.order, ...ids] });
      return ids;
    };
    api.remove = async (ids: string[]) => {
      sessionStorage.setItem("removed-jobs", JSON.stringify(ids));
      window.__fe.setState(st => ({order: st.order.filter(id => !ids.includes(id))}));
      return ids.length;
    };
  });
}

// Synthetic batches only. The core integration tests measure real FLAC output.
export async function stageAlbum(page: Page) {
  await page.evaluate(async () => {
    const url = performance.getEntriesByType("resource").map(r => r.name).find(u => new URL(u).pathname === "/src/lib/api.ts");
    const { api } = await import(url!);
    const paths = ["Disc 1/Studio.wav", "Disc 2/Studio.m4a", "Disc 2/Float.wav", "Bonus/Voice.mp3", "Bonus/Clip.mp4"]
      .map(name => "/samples/Album/" + name);
    const scan = api.scanInputs;
    const probe = api.probeFiles;
    api.scanInputs = async () => ({
      files:paths, folders:Object.fromEntries(paths.map(path => [path, path.slice(9, path.lastIndexOf("/"))])),
      errors:[], skippedDuplicates:0,
    });
    api.probeFiles = async (inputs: string[]) => inputs.map(path => {
      const i = paths.indexOf(path);
      return { path, info: { path, duration: 180, size: 34_500_000, video:i === 4 ? [{attachedPic:false}] : [], subtitles:[],
        audio:[{ index:i === 4 ? 1 : 0, codec:["pcm_s24le","alac","pcm_f32le","mp3","aac"][i],
          sampleFmt:i < 2 ? "s32" : "fltp", bitsPerSample:i < 2 ? 24 : i === 2 ? 32 : null, channels:2, sampleRate:48000 }] } };
    });
    api.flacTrial = async (path: string) => ({
      sampleSecs:30, segments:10, levels:[5,8,12].map((level, i) => ({
        level, bytes:4_800_000, encodeSecs:[0.18,0.32,1.67][i],
        estFullBytes:(path.endsWith(".wav") ? 29_500_000 : 35_470_000) - [0,1_250_000,1_600_000][i],
      })),
    });
    const state = window.__fe.getState();
    state.setConfig(c => { c.audioExport!.folder = "/samples/Exports"; });
    try { await state.dropHandler?.(["/samples/Album"]); }
    finally { api.probeFiles = probe; api.scanInputs = scan; }
  });
}
