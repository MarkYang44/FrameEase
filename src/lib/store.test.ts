import { expect, it, vi } from "vitest";
import { api } from "./api";
import { useStore, type Staged } from "./store";
import type { Capabilities, JobSettings } from "./types";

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
  vi.restoreAllMocks();
});
