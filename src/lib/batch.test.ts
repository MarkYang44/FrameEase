import { expect, it } from "vitest";
import { audioPrefs, recommend, audioJob, audioOutput, type AudioRow } from "./audio";
import { batchStats, comparable, folderOutput } from "./batch";
import type { AudioStream, Job, OutputSettings } from "./types";

const output = { dir: "custom", customDir: "/out", subfolder: "output", keepMetadata: true } as OutputSettings;
const track = (codec: string, bitsPerSample = 24, sampleFmt = "s32"): AudioStream =>
  ({ index: 1, channels: 2, codec, bitsPerSample, sampleFmt }) as AudioStream;
const row = (codec: string, video = false) => ({
  path: "/disc/1", folder: "disc", track: track(codec),
  info: { audio: [track(codec)], video: video ? [{attachedPic:false}] : [], subtitles: [] },
}) as unknown as AudioRow;

it("selects by codec and precision without resampling or re-encoding lossy audio", () => {
  expect(recommend(track("alac"))).toBe("flac");
  expect(recommend(track("pcm_s16le", 16, "s16"))).toBe("flac");
  expect(recommend(track("pcm_f32le", 32, "flt"))).toBe("wavpack");
  expect(recommend(track("pcm_s32le", 32))).toBe("wavpack");
  expect(recommend(track("pcm_s32le", 0))).toBe("wavpack");
  expect(recommend(track("pcm_f64le", 64, "dbl"))).toBe("keep");
  for (const codec of ["aac", "mp3", "opus", "flac", "wavpack", "unknown"]) {
    expect(recommend(track(codec, 0, "fltp"))).toBe("keep");
  }
});

it("keeps old defaults and validates preferences independently, including the location override", () => {
  expect(audioPrefs()).toMatchObject({mode:"lossy", lossyCodec:"aac", rate:128, flacLevel:8});
  const prefs = audioPrefs({mode:"lossless", flacLevel:11, rate:777, losslessCodec:"mp3", folder:null, keepMetadata:false});
  expect(prefs).toMatchObject({mode:"lossless", flacLevel:8, rate:128, losslessCodec:"flac"});
  expect(audioOutput(output, prefs)).toMatchObject({dir:"besideSource", customDir:null, keepMetadata:false});
  expect(audioOutput(output, audioPrefs()).customDir).toBe("/out");
  expect(audioPrefs({minSavings: null}).minSavings).toBeNull();
  expect(audioPrefs({minSavings: 100}).minSavings).toBeUndefined();
  expect(audioPrefs({minSavings: 0}).minSavings).toBe(0);
  expect(audioOutput(output, audioPrefs({folder:"/custom"})).customDir).toBe("/custom");
});

it("uses the root only for imports with a custom destination, without mutating defaults", () => {
  const custom = {...output, preserveFolders:true};
  expect(folderOutput(custom, "album/disc").relativeDir).toBe("album/disc");
  expect(folderOutput(custom).relativeDir).toBeUndefined();
  expect(folderOutput({...custom, dir:"besideSource"}, "album").relativeDir).toBeUndefined();
  expect(custom).not.toHaveProperty("relativeDir");
});

it("snapshots smart choices per file, preserves compressed tracks and skips standalone originals", () => {
  const prefs = audioPrefs({mode:"smart", minSavings:3, flacLevel:12, preserveFolders:true});
  const dest = audioOutput(output, prefs);
  expect(audioJob(row("alac"), prefs, dest)).toMatchObject({kind:"audio", codec:"flac", flacLevel:12, minSavings:3,
    output:{relativeDir:"disc"}});
  expect(audioJob(row("aac"), prefs, dest)).toBeNull();
  expect(audioJob(row("aac", true), prefs, dest)).toMatchObject({kind:"extract", streamIndex:1, audioWorkspace:true});
  expect(audioJob(row("pcm_s24le", true), prefs, dest)).not.toHaveProperty("minSavings");
});

const job = (state: Job["state"], extra = {}) => ({
  state, progress:0, stats:{etaSecs:null}, elapsedMs:40_000, source:{size:500, video:null, audioTracks:1, subtitleTracks:0},
  spec:{kind:"audio"}, verify:{ok:true}, outputSize:300, ...extra,
}) as unknown as Job;

it("computes net savings only for verified comparable jobs, including negative deltas", () => {
  const results = [job("done"), job("done", {outputSize:550}), job("skipped"), job("failed"), job("cancelled"),
    job("done", {spec:{kind:"extract"}}), job("done", {verify:null})];
  expect(batchStats(results)).toMatchObject({finished:7, fraction:1, saved:150, eta:null});
  expect(comparable(job("done", {source:{video:"h264", audioTracks:1}}))).toBe(false);
  expect(comparable(job("done", {spec:{kind:"convert", settings:{trim:{start:1}}}}))).toBe(false);
});

it("estimates the remaining queue from active work and suppresses uncertain ETAs", () => {
  const running = job("encoding", {progress:0.5, stats:{etaSecs:10}});
  const list = [running, job("waiting"), job("done")];
  expect(batchStats(list)).toMatchObject({finished:1, fraction:0.5, eta:30});
  expect(batchStats(list, true).eta).toBeNull();
  expect(batchStats([running, job("needsInput")]).eta).toBeNull();
  expect(batchStats([job("probing")]).eta).toBeNull();
  expect(batchStats([running, running, job("waiting"), job("waiting")]).eta).toBe(30);
});

it("uses verified timings from the same batch for short tracks without a live ETA", () => {
  const active = job("encoding", {createdAt:30, progress:0.5});
  const list = [job("done", {createdAt:10}), active, job("waiting", {createdAt:30})];
  expect(batchStats(list).eta).toBeNull();
  list.push(job("done", {createdAt:30, elapsedMs:1200}), job("skipped", {createdAt:30, elapsedMs:800}));
  expect(batchStats(list).eta).toBeCloseTo(1.5);
  expect(batchStats(list, true).eta).toBeNull();
  expect(batchStats([...list, job("needsInput")]).eta).toBeNull();
  expect(batchStats([...list, job("failed", {createdAt:30})]).eta).toBeCloseTo(1.5);
  expect(batchStats([...list, job("encoding", {createdAt:40})]).eta).toBeNull();
});
