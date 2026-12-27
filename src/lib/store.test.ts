import { afterEach, expect, it, vi } from "vitest";
import { api } from "./api";
import { useStore, type Staged } from "./store";
import type { Capabilities, JobSettings, QueueStatus } from "./types";

afterEach(() => {
  vi.restoreAllMocks();
  useStore.setState(useStore.getInitialState());
});

const settings = { audio: { mode: "copy", onIncompatible: "ask" } } as JobSettings;
const ready = (path: string): Staged => ({
  path, info: {} as Staged["info"], loading: false, error: null, preview: null,
});

it("previews and queues only the chosen per-file encoder without changing the defaults", async () => {
  const a = { ...ready("a.mp4"), folder: "vacation" };
  const b = ready("b.mp4");
  const defaults = { ...settings, video: { codec: "h264", level: 25, rate: { kind: "level" } },
    output: { dir: "custom", preserveFolders: true } } as JobSettings;
  useStore.setState({ settings: defaults, staged: [a, b], init: {kind:"ready"} });
  const preview = vi.spyOn(api, "planPreview").mockResolvedValue([]);
  vi.spyOn(api, "describeSettings").mockRejectedValue("mock");
  const enqueue = vi.spyOn(api, "enqueue").mockResolvedValue(["job-a", "job-b"]);
  useStore.getState().setPicks(new Map([[a.info!, {codec:"hevc", encoder:"libx265", level:75, quality:"crf:30", bytes:1400}]]));
  await vi.waitFor(() => expect(preview).toHaveBeenCalled());
  await useStore.getState().startStaged();
  const first = { video: {codec:"hevc", encoder:"libx265", level:75}, output:{relativeDir:"vacation"} };
  expect(preview.mock.calls[0][0]).toMatchObject([{settings:first}, {settings:defaults}]);
  expect(enqueue.mock.calls[0][0]).toMatchObject([{settings:first}, {settings:defaults}]);
  expect(defaults.video.codec).toBe("h264");
  expect(defaults.video.level).toBe(25);
  useStore.setState({staged:[ready("a.mp4")]});
  useStore.getState().setPicks(new Map([[a.info!, {codec:"hevc", encoder:"libx265", level:75, quality:"crf:30", bytes:1400}]]));
  expect(useStore.getState().staged[0].pick).toBeUndefined();
});

it("removes only acknowledged inputs, even when a probe finishes during enqueue", async () => {
  const a = ready("a.mp4");
  const b = ready("b.mp4");
  useStore.setState({ settings, staged: [a, { ...b, info: null, loading: true }] });
  const enqueue = vi.spyOn(api, "enqueue").mockImplementation(async () => {
    useStore.setState({ staged: [{ ...a }, b] });
    return ["job-a"];
  });
  await useStore.getState().startStaged();
  expect(enqueue.mock.calls[0][0]).toMatchObject([{ input: "a.mp4" }]);
  expect(useStore.getState().staged).toEqual([b]);
});

it("does not double submit or remove a newly re-added copy of the same path", async () => {
  const a = ready("a.mp4");
  useStore.setState({ settings, staged: [a] });
  const enqueue = vi.spyOn(api, "enqueue").mockResolvedValue(["job-a"]);
  const start = useStore.getState().startStaged;
  const first = start();
  const second = start();
  const replacement = ready(a.path);
  useStore.setState({ staged: [replacement] });
  await Promise.all([first, second]);
  expect(enqueue).toHaveBeenCalledTimes(1);
  expect(useStore.getState().staged[0]).toBe(replacement);
});

it("preserves each input folder and leaves duplicates staged for an explicit retry", async () => {
  const a = { ...ready("a.mp4"), folder: "album/disc 1" };
  const b = { ...ready("b.mp4"), folder: "album/disc 2" };
  const output = { dir: "custom", customDir: "/out", preserveFolders: true } as JobSettings["output"];
  useStore.setState({ settings: { ...settings, output }, staged: [a, b] });
  const enqueue = vi.spyOn(api, "enqueue").mockResolvedValue(["first", null]);
  await useStore.getState().startStaged();
  expect(enqueue.mock.calls[0][1]).toBe(true);
  expect(enqueue.mock.calls[0][0]).toMatchObject([
    { settings: { output: { relativeDir: a.folder } } },
    { settings: { output: { relativeDir: b.folder } } },
  ]);
  expect(output.relativeDir).toBeUndefined();
  expect(useStore.getState().staged).toEqual([b]);
});

it("releases a failed submission for retry and never resumes a paused queue", async () => {
  const a = ready("a.mp4");
  useStore.setState({ settings, staged: [a], status: { paused: true, recovered: 1 } as QueueStatus });
  const pause = vi.spyOn(api, "setPaused").mockResolvedValue();
  vi.spyOn(api, "enqueue").mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce(["a"]);
  await expect(useStore.getState().startStaged()).rejects.toThrow("offline");
  expect(useStore.getState().staged).toEqual([a]);
  await useStore.getState().startStaged();
  expect(useStore.getState().staged).toHaveLength(0);
  expect(pause).not.toHaveBeenCalled();
});

it("allows one-click AAC only for the affected jobs and leaves the Ask preference intact", async () => {
  const settings = { audio: { mode: "copy", onIncompatible: "ask" } } as JobSettings;
  const issue = { code: "audioIncompatible", params: { codec: "pcm_f32le" }, fixes: [{ id: "audioTranscode" }] };
  const file = (path: string, issues: typeof issue[]): Staged => ({
    path, info: {} as Staged["info"], loading: false, error: null,
    preview: { path, ok: !issues.length, issues, warnings: [], summary: null, plannedOutput: null, error: null },
  });
  const staged = [file("pcm.mp4", [issue]), file("aac.mp4", [])];
  useStore.setState({ settings, staged, caps: { audioEncoders: ["aac"] } as Capabilities });
  const enqueue = vi.spyOn(api, "enqueue").mockResolvedValue(["1", "2"]);
  await useStore.getState().startStaged();
  expect(enqueue.mock.calls[0][0]).toMatchObject([
    { input: "pcm.mp4", settings: { audio: { onIncompatible: "transcode" } } },
    { input: "aac.mp4", settings: { audio: { onIncompatible: "ask" } } },
  ]);
  expect(settings.audio.onIncompatible).toBe("ask");
});
