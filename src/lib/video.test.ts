import { afterAll, beforeAll, expect, it, vi } from "vitest";
import type { Bootstrap, JobSettings, RateControl } from "./types";
import { minimumSavings, presetForLevel, qualityPreset, qualityText, savingsEligible } from "./video";

let defaults: JobSettings;

beforeAll(async () => {
  vi.stubGlobal("location", { search: "?still" });
  const { invoke } = await import("./mock");
  defaults = (await invoke<Bootstrap>("bootstrap")).config.defaults;
});
afterAll(() => vi.unstubAllGlobals());

it("keeps the savings check and CPU retry opt-in", () => {
  expect(savingsEligible(defaults)).toBe(true);
  expect(minimumSavings(defaults)).toBeNull();
  expect(defaults.video.cpuRetry).toBe(false);
});

it("distinguishes a zero percent limit from a disabled savings check", () => {
  const s = structuredClone(defaults);
  s.video.minSavings = 0;
  expect(minimumSavings(s)).toBe(0);
  s.video.minSavings = null;
  expect(minimumSavings(s)).toBeNull();
});

it("ignores the saved threshold during a trim or RIFE job and restores it afterwards", () => {
  const s = structuredClone(defaults);
  s.video.minSavings = 12;
  s.trim = { start: 1, end: null };
  expect(minimumSavings(s)).toBeNull();
  s.trim = null;
  s.video.transforms.rife = true;
  expect(minimumSavings(s)).toBeNull();
  s.video.transforms.rife = false;
  expect(minimumSavings(s)).toBe(12);
});

it.each(["lossless", "copy"] as const)("excludes %s jobs from the savings check", (mode) => {
  const s = structuredClone(defaults);
  s.video.mode = mode;
  s.video.minSavings = 99;
  expect(savingsEligible(s)).toBe(false);
  expect(minimumSavings(s)).toBeNull();
});

it("matches the measured quality levels to the inspector presets", () => {
  const s = structuredClone(defaults);
  for (const [level, preset] of [[25, "high"], [50, "balanced"], [75, "small"], [51, "custom"]] as const) {
    s.video.level = level;
    expect(presetForLevel(level)).toBe(preset);
    expect(qualityPreset(s)).toBe(preset);
  }
});

it("does not label custom rate controls with a previously selected quality level", () => {
  const s = structuredClone(defaults);
  const rates: RateControl[] = [
    { kind: "native", value: 60 },
    { kind: "bitrate", kbps: 1800, twoPass: false },
    { kind: "targetSize", megabytes: 3, twoPass: true },
  ];
  for (const rate of rates) {
    s.video.rate = rate;
    expect(qualityPreset(s)).toBe("custom");
  }
});

it("shows native encoder scales consistently in recommendations and queue rows", () => {
  expect(qualityText("q:53", null)).toBe("q:v 53");
  expect(qualityText("crf:19.5", "libx264")).toBe("x264 CRF 19.5");
  expect(qualityText("bitrate:1800", "libx264")).toBe("1800 kbps");
});
