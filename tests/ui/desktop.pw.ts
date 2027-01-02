import { captureAudioJobs, loadSample, sampleMedia, showRecoveryJobs, simulateMissedGoal, stageAlbum, stagePcm, switchDropTarget } from "./sample";
import { expect, test, type Page } from "@playwright/test";
import type { useStore } from "../../src/lib/store";

declare global {
  interface Window { __fe: typeof useStore; }
}

// These are layout/localization checks against the labeled browser preview.
// Encoding correctness is covered separately by the Rust/FFmpeg integration tests.
async function open(page: Page) {
  await page.goto("/");
  await expect(page.locator(".ins__value")).toBeVisible();
}

async function language(page: Page, locale: "en" | "zh-CN") {
  await page.locator(".nav__item").last().click();
  await page.locator("select").filter({ has: page.locator('option[value="en"]') }).selectOption(locale);
  await expect(page.locator("html")).toHaveAttribute("lang", locale);
}

test("settings stays at the window bottom across views, sizes, and notifications", async ({ page }) => {
  await open(page);
  for (const [width, height] of [[1280, 820], [920, 620], [1440, 1000]]) {
    await page.setViewportSize({ width, height });
    for (const view of [3, 4, 5, 1, 2, 0]) {
      await page.locator(".nav__item").nth(view).click();
      await expect.poll(() => page.locator(".nav").evaluate((el) => el.getBoundingClientRect().bottom)).toBe(height);
      // The version label sits at the bottom edge, with Settings directly above it.
      await expect(page.locator(".nav__version")).toBeVisible();
      const button = await page.locator(".nav__item").last().boundingBox();
      const version = await page.locator(".nav__version").boundingBox();
      expect(version!.y + version!.height).toBeCloseTo(height - 14, 0);
      // 2px flex gap of the nav + 6px top margin of the label.
      expect(version!.y - (button!.y + button!.height)).toBeCloseTo(8, 0);
    }
  }
  await page.evaluate(async () => {
    const path = "/node_modules/.vite/deps/sonner.js";
    const { toast } = await import(path) as typeof import("sonner");
    toast("Layout regression check");
  });
  await expect(page.locator(".nav")).toHaveCSS("height", "1000px");
});

test("a queue position received before job details renders only once", async ({ page }) => {
  await open(page);
  const order = await page.evaluate(() => {
    // Simulate a cold start. The preview's next progress event supplies the missing job.
    const { jobs, order } = window.__fe.getState();
    const pending = { ...jobs };
    delete pending[order[1]];
    window.__fe.setState({ jobs: pending });
    return order;
  });
  await page.waitForFunction(id => !!window.__fe.getState().jobs[id], order[1]);
  expect(await page.evaluate(() => window.__fe.getState().order)).toEqual(order);
  await expect(page.locator(".item[data-state]")).toHaveCount(order.length);
});

test("the inspector wraps long values and cannot pan horizontally", async ({ page }) => {
  await open(page);
  await page.setViewportSize({ width: 920, height: 620 });
  await page.getByRole("button", { name: "高级设置", exact: true }).click();
  // A debounced encoder lookup can replace direct edits to the store. Supply
  // the long name at the API boundary and request a fresh quality level.
  await page.evaluate(async () => {
    const url = performance.getEntriesByType("resource").map(r => r.name).find(u => new URL(u).pathname === "/src/lib/api.ts");
    const { api } = await import(url!) as typeof import("../../src/lib/api");
    const describe = api.describeSettings;
    api.describeSettings = async settings => ({ ...await describe(settings), label: "hardware_encoder_".repeat(16) });
  });
  await page.getByRole("radio", {name: "高画质", exact: true}).click();
  await expect(page.locator(".ins__value")).toContainText("hardware_encoder_".repeat(16));
  await expect.poll(() => page.locator(".inspector").evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
  await page.locator(".inspector").evaluate((el) => { el.scrollLeft = 1000; el.scrollTop = 500; });
  expect(await page.locator(".inspector").evaluate((el) => el.scrollLeft)).toBe(0);
  expect(await page.locator(".inspector").evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
});

test("switching language refreshes unchanged memoized queue rows", async ({ page }) => {
  await open(page);
  const done = page.locator('.item[data-state="done"]');
  await page.getByRole("button", { name: "详情", exact: true }).first().click();
  // Keep the row mounted, with unchanged job props, while changing the locale.
  await page.evaluate(() => window.__fe.getState().setConfig((config) => { config.locale = "en"; }));
  await expect(done).toContainText("Verified");
  await expect(done).toContainText("Elapsed 5 min 12 sec");
  await expect(done).toContainText("Track 1 data hash");
  await page.evaluate(() => window.__fe.getState().setConfig((config) => { config.locale = "zh-CN"; }));
  await expect(done).toContainText("已校验");
  await expect(done).toContainText("用时 5 分 12 秒");
  await expect(done).toContainText("轨道 1 数据哈希");
});

test("all inspector modes and preset menus fit in an English minimum-size window", async ({ page }) => {
  await open(page);
  await language(page, "en");
  await page.setViewportSize({ width: 920, height: 620 });
  await page.locator(".nav__item").first().click();
  const inspector = page.locator(".inspector");
  await page.getByRole("button", { name: "Advanced", exact: true }).click();
  for (const mode of ["Lossless", "Stream copy", "Lossy"]) {
    await inspector.getByRole("radio", { name: mode, exact: true }).click();
    await expect.poll(() => inspector.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
    const text = await inspector.innerText();
    // This folder is persisted user data and deliberately keeps its original name.
    expect(text.replaceAll("FrameEase 输出", "output")).not.toMatch(/\p{Script=Han}/u);
  }
  await inspector.getByRole("button", { name: /Current settings/ }).click();
  await expect(page.getByRole("menu")).toContainText("H.264 · Balanced (compatible)");
  await expect(page.getByRole("menu")).not.toContainText("均衡");
  await page.keyboard.press("Escape");
  // The closing menu stays mounted for its exit animation on slower machines.
  await expect(page.getByRole("menu")).toHaveCount(0);
  await inspector.getByRole("button", { name: "Preset actions" }).click();
  await expect(page.getByRole("menu")).toBeVisible();
  const box = await page.getByRole("menu").boundingBox();
  expect(box!.x + box!.width).toBeLessThanOrEqual(920);
});

test("media details, trimming, and track tools use English after a file is loaded", async ({ page, context }) => {
  await open(page);
  await language(page, "en");
  await loadSample(page);
  for (const view of [2, 3, 4]) {
    await switchDropTarget(page, () => page.locator(".nav__item").nth(view).click());
    await page.evaluate(() => window.__fe.getState().dropHandler?.(["/samples/input.mp4"]));
    await expect(page.locator(".page__inner")).toContainText("input.mp4");
    expect(await page.locator(".page__inner").innerText()).not.toMatch(/\p{Script=Han}/u);
    if (view === 3) {
      await switchDropTarget(page, () => page.getByRole("tab", { name: "Extract tracks" }).click());
      await page.evaluate(() => window.__fe.getState().dropHandler?.(["/samples/input.mp4"]));
      await expect(page.locator(".table")).toContainText("2 channels");
      expect(await page.locator(".page__inner").innerText()).not.toMatch(/\p{Script=Han}/u);
    }
  }
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.getByRole("button", { name: "Copy as text" }).click();
  const report = await page.evaluate(() => navigator.clipboard.readText());
  expect(report).toContain("Audio #1: aac 2 channels");
  expect(report).not.toMatch(/\p{Script=Han}/u);
});

test("MP4 with float PCM offers a one-time AAC conversion in both languages", async ({ page }) => {
  await open(page);
  await page.evaluate(media => {
    const path = "float.mp4";
    window.__fe.setState({ staged: [{
      path, loading: false, error: null,
      info: { ...media, path, video: [], audio: [{ ...media.audio[0], codec: "pcm_f32le" }], subtitles: [], duration: 235, size: 538000000 },
      preview: { path, ok: false, warnings: [], summary: null, plannedOutput: null, error: null,
        issues: [{ code: "audioIncompatible", params: { codec: "pcm_f32le", track: "1", container: "mp4" }, fixes: [{ id: "audioTranscode" }] }] },
    }] });
  }, sampleMedia());
  await expect(page.locator(".start-bar button")).toContainText("转为 AAC");
  await expect(page.locator(".summary")).toContainText("其余转为 AAC");
  await language(page, "en");
  await page.locator(".nav__item").first().click();
  await expect(page.locator(".start-bar button")).toContainText("Convert to AAC and start");
  await page.evaluate(() => window.__fe.setState({ caps: null }));
  await expect(page.locator(".start-bar button")).not.toContainText("AAC");
});

test("RIFE is opt-in, locks the frame rate and turns off for copy mode", async ({ page }) => {
  await open(page);
  const ai = page.getByRole("checkbox", { name: /RIFE/ });
  await expect(ai).not.toBeChecked();
  await ai.check();
  await expect(page.locator(".summary")).toContainText("RIFE 60 fps");
  await page.getByRole("button", { name: "高级设置", exact: true }).click();
  const fps = page.locator('select').filter({ has: page.locator('option[value="60"]') });
  await expect(fps).toBeDisabled();
  await expect(fps).toHaveValue("60");
  await page.getByRole("radio", { name: "30 fps" }).click();
  await expect(fps).toHaveValue("30");
  await expect(page.locator(".summary")).toContainText("RIFE 30 fps");
  await language(page, "en");
  await page.locator(".nav__item").first().click();
  await expect(page.getByRole("checkbox", { name: /RIFE AI interpolation/ })).toBeChecked();
  await expect(page.getByRole("radio", { name: "30 fps" })).toBeChecked();
  await page.evaluate(() => window.__fe.getState().setConfig((c) => { c.locale = "zh-CN"; }));
  await page.getByText("流复制", { exact: true }).first().click();
  await expect(ai).toHaveCount(0);
  expect(await page.evaluate(() => window.__fe.getState().settings!.video.transforms.rife)).toBe(false);
});

test("audio compression stages tracks, skips silent inputs and queues the requested bitrate", async ({ page }) => {
  await open(page);
  await page.setViewportSize({ width: 920, height: 620 });
  await switchDropTarget(page, () => page.getByTitle("音频", { exact: true }).click());
  await expect(page.getByRole("complementary", { name: "音频压缩" })).toBeVisible();
  await page.evaluate(async () => {
    const url = performance.getEntriesByType("resource").map(r => r.name).find(u => new URL(u).pathname === "/src/lib/api.ts");
    const { api } = await import(url!);
    const a = { codec: "aac", duration: 10, channels: 2, bitRate: 192000 };
    api.probeFiles = async (paths: string[]) => paths.map((path, i) => ({
      path, info: { path, duration: 10, size: 500000, audio: i === 2 ? [] : [{ ...a, index: 1 }, { ...a, index: 2, channels: 6 }] },
    }));
    api.enqueue = async (specs: unknown[]) => { sessionStorage.setItem("audio-jobs", JSON.stringify(specs)); return specs.map((_, i) => String(i)); };
    window.__fe.getState().dropHandler?.(["/samples/a.wav", "/samples/b.mkv", "/samples/c.mp4"]);
  });
  await expect(page.locator(".audio-file")).toHaveCount(3);
  await language(page, "en");
  await page.getByTitle("Audio", { exact: true }).click();
  await expect(page.locator(".audio-file").last()).toContainText("No audio tracks");
  await page.locator(".audio-file select").first().selectOption("2");
  await expect(page.getByText(/mixed down to stereo/)).toBeVisible();
  await page.getByRole("radio", { name: "MP3" }).click();
  await page.getByRole("combobox", { name: "Bitrate" }).selectOption("96");
  await expect(page.locator(".inspector")).toHaveJSProperty("scrollLeft", 0);
  await expect(page.locator(".work")).toHaveJSProperty("scrollLeft", 0);
  await page.getByRole("button", { name: "Add to queue (2)" }).click();
  await expect(page.locator(".audio-file")).toHaveCount(1);
  const jobs = await page.evaluate(() => JSON.parse(sessionStorage.getItem("audio-jobs")!));
  expect(jobs[0]).toMatchObject({ kind: "audio", streamIndex: 2, codec: "mp3", bitrateKbps: 96 });
  expect(jobs[0]).not.toHaveProperty("flacLevel");
  expect(jobs[1].streamIndex).toBe(1);
});

test("compact panes keep the selected RIFE rate when switching panes and resizing", async ({ page }) => {
  await open(page);
  const panes = page.locator(".pane-switch button");
  const inspector = page.locator(".inspector");
  const work = page.locator(".work");
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(work).toBeVisible();
  await expect(inspector).toBeHidden();
  await panes.last().click();
  await inspector.getByRole("checkbox", { name: /RIFE/ }).check();
  const thirty = inspector.getByRole("radio", { name: "30 fps" });
  await thirty.click();
  await panes.first().click();
  await expect(inspector).toBeHidden();
  await expect(work).toBeVisible();
  await page.setViewportSize({ width: 768, height: 1024 });
  await panes.last().focus();
  await page.keyboard.press("Enter");
  await expect(work).toBeHidden();
  await expect(thirty).toBeChecked();
  await page.setViewportSize({ width: 1280, height: 820 });
  await expect(panes.first()).toBeHidden();
  await expect(inspector).toBeVisible();
  await expect(work).toBeVisible();
  await expect(thirty).toBeChecked();
  await expect(inspector.locator(".summary")).toContainText("RIFE 30 fps");
});

test("lossless audio checks precision, survives pane changes and clears only audio jobs", async ({ page }) => {
  await open(page);
  await language(page, "en");
  await loadSample(page);
  await captureAudioJobs(page);
  const nav = page.locator(".nav__item");
  await expect(nav.nth(1)).toHaveAccessibleName("Audio");
  await switchDropTarget(page, () => nav.nth(1).click());
  await expect(page.locator(".drop")).toContainText("Add folder");
  await page.setViewportSize({ width: 390, height: 844 });
  await page.evaluate(() => window.__fe.getState().dropHandler?.(["/samples/input.mp4"]));
  await expect(page.locator(".audio-file")).toHaveCount(1);
  await page.locator(".pane-switch button").last().click();
  await page.getByRole("radio", { name: "Lossless", exact: true }).click();
  const wavpack = page.getByRole("radio", { name: "WavPack" });
  await expect(wavpack).toBeChecked();
  await expect(page.getByRole("combobox", { name: "Bitrate" })).toHaveCount(0);
  await page.getByRole("radio", { name: "FLAC" }).click();
  await expect(page.getByRole("alert")).toContainText("Choose WavPack");
  await page.setViewportSize({ width: 1280, height: 820 });
  await expect(page.locator(".start-bar button")).toBeDisabled();
  await wavpack.click();
  await nav.first().click();
  await nav.nth(1).click();
  await expect(wavpack).toBeChecked();
  await page.keyboard.press("Control+Enter");
  const done = page.locator('.work [data-state="done"]');
  await expect(done).toHaveCount(1);
  await expect(done).toContainText("Lossless");
  await expect(done).not.toContainText("kbps");
  const spec = await page.evaluate(() => window.__fe.getState().jobs["sample-audio-0"].spec);
  expect(spec).toMatchObject({ kind: "audio", streamIndex: 1, codec: "wavpack" });
  expect(spec).not.toHaveProperty("bitrateKbps");
  expect(spec).not.toHaveProperty("flacLevel");
  await done.locator("[aria-expanded]").click();
  await expect(done).toContainText("Audio samples");
  await page.locator(".hold").focus();
  await page.keyboard.down("Space");
  await expect(page.locator(".drop")).toBeVisible();
  await page.keyboard.up("Space");
  expect(await page.evaluate(() => JSON.parse(sessionStorage.getItem("removed-jobs")!))).toEqual(["sample-audio-0"]);
  await nav.first().click();
  await expect(done).toHaveCount(1);
});

test("integer multichannel audio offers FLAC and Apple Lossless without stereo downmix", async ({ page }) => {
  await open(page);
  await captureAudioJobs(page);
  await switchDropTarget(page, () => page.locator(".nav__item").nth(1).click());
  await stagePcm(page);
  await expect(page.locator(".audio-file")).toContainText("24-bit");
  await expect(page.locator(".inspector")).toContainText("混合为立体声");
  await page.getByRole("radio", { name: "无损压缩" }).click();
  await expect(page.getByRole("radio", { name: "FLAC" })).toBeChecked();
  await expect(page.locator(".inspector")).not.toContainText("混合为立体声");
  await expect(page.getByRole("radio", { name: /高压缩.*8/ })).toBeChecked();
  await page.getByRole("radio", { name: /ALAC/ }).click();
  await expect(page.getByRole("radiogroup", { name: "FLAC 压缩等级" })).toHaveCount(0);
  await page.getByRole("checkbox", { name: "保留音频标签" }).uncheck();
  await page.locator(".start-bar button").click();
  await expect(page.locator('.work [data-state="done"]')).toContainText("ALAC");
  const spec = await page.evaluate(() => window.__fe.getState().jobs["sample-audio-0"].spec);
  expect(spec).toMatchObject({ codec: "alac", streamIndex: 0, output: { keepMetadata: false } });
  expect(spec).not.toHaveProperty("bitrateKbps");
  expect(spec).not.toHaveProperty("flacLevel");
});

test("FLAC levels default to 8 and stay attached to each queued export", async ({ page }) => {
  await open(page);
  await language(page, "en");
  await captureAudioJobs(page);
  await switchDropTarget(page, () => page.locator(".nav__item").nth(1).click());
  await stagePcm(page, ["/samples/a.wav", "/samples/b.wav"]);
  const group = page.getByRole("radiogroup", { name: "FLAC compression level" });
  await expect(group).toHaveCount(0);
  await page.getByRole("radio", { name: "Lossless", exact: true }).click();
  const levels = group.getByRole("radio");
  await expect(levels).toHaveCount(3);
  await expect(levels.nth(1)).toBeChecked();
  await expect(page.locator(".summary")).toContainText("Level 8");
  await page.locator(".start-bar button").click();
  const done = page.locator('.work [data-state="done"]');
  await expect(done).toHaveCount(2);
  await expect(done.first()).toContainText("Level 8");
  await stagePcm(page, ["/samples/c.wav"]);
  await page.setViewportSize({ width: 320, height: 568 });
  await page.locator(".pane-switch button").last().click();
  await levels.nth(1).press("ArrowRight");
  await expect(levels.last()).toBeChecked();
  await expect(page.locator(".summary")).toContainText("Level 12");
  await page.getByRole("radio", { name: "WavPack" }).click();
  await expect(group).toHaveCount(0);
  await expect(page.locator(".summary")).not.toContainText("Level");
  await page.getByRole("radio", { name: "FLAC", exact: true }).click();
  await expect(levels.last()).toBeChecked();
  await page.locator(".pane-switch button").first().click();
  await page.locator(".start-bar button").click();
  await expect(done.last()).toContainText("Level 12");
  await page.setViewportSize({ width: 920, height: 620 });
  await levels.first().click();
  await expect(page.locator(".summary")).toContainText("Level 5");
  await stagePcm(page, ["/samples/d.wav"]);
  await page.locator(".start-bar button").click();
  await expect(done.last()).toContainText("Level 5");
  const specs = await page.evaluate(() => Object.values(window.__fe.getState().jobs)
    .map(j => j.spec).filter(s => s.kind === "audio"));
  expect(specs.map(s => s.flacLevel)).toEqual([8, 8, 12, 5]);
  for (const spec of specs) expect(spec).not.toHaveProperty("bitrateKbps");
  await expect(done.first()).toContainText("Level 8");
});

async function stagePair(page: Page) {
  await page.goto("/?still");
  await expect(page.locator(".ins__value")).toBeVisible();
  await loadSample(page);
  await page.evaluate(async () => {
    await window.__fe.getState().addPaths(["/samples/A.mp4", "/samples/B.mp4"]);
    const url = performance.getEntriesByType("resource").map(r => r.name).find(u => new URL(u).pathname === "/src/lib/api.ts");
    const { api } = await import(url!);
    api.enqueue = async (jobs: unknown[]) => {
      sessionStorage.setItem("batch", JSON.stringify(jobs));
      return jobs.map((_, i) => String(i));
    };
    api.setPaused = async (paused: boolean) => sessionStorage.setItem("pause", String(paused));
  });
}

test("a late probe survives submitting a partially read batch", async ({ page }) => {
  await stagePair(page);
  await page.evaluate(async () => {
    const url = performance.getEntriesByType("resource").map(r => r.name).find(u => new URL(u).pathname === "/src/lib/api.ts");
    const { api } = await import(url!);
    const probe = api.probeFiles;
    const enqueue = api.enqueue;
    api.probeFiles = async (paths: string[]) => {
      await new Promise<void>(resolve => window.addEventListener("read-C", () => resolve(), {once:true}));
      return probe(paths);
    };
    api.enqueue = async (specs: unknown[]) => {
      const ids = await enqueue(specs);
      await new Promise<void>(resolve => window.addEventListener("ack", () => resolve(), {once:true}));
      return ids;
    };
    void window.__fe.getState().addPaths(["/samples/C.mp4"]);
  });
  await expect(page.getByText("读取信息…")).toBeVisible();
  const button = page.locator(".start-bar button");
  await button.click();
  await expect(button).toBeDisabled();
  await page.evaluate(() => window.dispatchEvent(new Event("read-C")));
  await expect(page.getByText("读取信息…")).toHaveCount(0);
  await page.keyboard.press("Meta+Enter");
  await page.evaluate(() => window.dispatchEvent(new Event("ack")));
  await expect(button).toHaveText("开始处理 1 个文件");
  await expect(page.getByText("C.mp4", {exact:true})).toBeVisible();
  expect(await page.evaluate(() => JSON.parse(sessionStorage.getItem("batch")!).map((s: {input:string}) => s.input)))
    .toEqual(["/samples/A.mp4","/samples/B.mp4"]);
});

test("trial and quit dialogs contain focus and block desktop shortcuts", async ({ page }) => {
  await stagePair(page);
  const trigger = page.getByRole("button", { name: "试压", exact: true });
  await trigger.click();
  const file = page.getByRole("combobox", { name: "文件", exact: true });
  await expect(file).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(page.getByRole("button", { name: "关闭" })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(file).toBeFocused();
  for (const key of ["Meta+Enter", "Control+Enter", "Control+Comma"]) await page.keyboard.press(key);
  expect(await page.evaluate(() => sessionStorage.getItem("batch"))).toBeNull();
  await expect(file).toBeFocused();
  await page.evaluate(() => window.__fe.setState({ closeRequest: 1 }));
  await expect(page.locator("dialog[open]")).toHaveCount(2);
  await page.keyboard.press("Control+Enter");
  await page.keyboard.press("Escape");
  await expect(page.locator("dialog[open]")).toHaveCount(1);
  await expect(file).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(trigger).toBeFocused();
  expect(await page.evaluate(() => sessionStorage.getItem("batch"))).toBeNull();
  await page.keyboard.press("Control+Enter");
  await expect(page.locator(".start-bar")).toHaveCount(0);
  expect(await page.evaluate(() => JSON.parse(sessionStorage.getItem("batch")!).length)).toBe(2);
});

test("trial selection clears finished frames and ignores a superseded encode", async ({ page }) => {
  await stagePair(page);
  await page.evaluate(async () => {
    const url = performance.getEntriesByType("resource").map(r => r.name).find(u => new URL(u).pathname === "/src/lib/api.ts");
    const { api } = await import(url!);
    let count = 0;
    api.trialRun = async ({ path }: {path: string}) => {
      if (++count === 2) await new Promise<void>(resolve => window.addEventListener("finish-old", () => resolve(), {once: true}));
      return { ...{bytes: 400, segmentSecs: 10, start: 2, sourceSegmentBytes: null, estFullBytes: null, speed: null,
        psnr: null, ssim: null, summary: {}, warnings: []}, output: path + ".trial", vmaf: path.endsWith("A.mp4") ? 80 : 90 };
    };
    api.trialCancel = async () => sessionStorage.setItem("cancelled", "yes");
    const frame = api.extractFrame;
    api.extractFrame = async (path: string) => {
      sessionStorage.setItem("frames", (sessionStorage.getItem("frames") ?? "") + path + "|");
      return frame();
    };
  });
  await page.getByRole("button", { name: "试压", exact: true }).click();
  const run = page.getByRole("button", { name: "开始试压" });
  const file = page.locator(".trial-controls select");
  const metrics = page.locator(".metric-grid");
  await run.click();
  await expect(metrics).toContainText("80.0");
  await expect(page.locator(".compare img")).toHaveCount(2);
  await file.selectOption("/samples/B.mp4");
  await expect(metrics).toHaveCount(0);
  await expect(page.locator(".compare")).toHaveCount(0);
  await file.selectOption("/samples/A.mp4");
  await run.click();
  await expect(page.getByText("正在编码片段…")).toBeVisible();
  await file.selectOption("/samples/B.mp4");
  await run.click();
  await expect(metrics).toContainText("90.0");
  await page.evaluate(() => window.dispatchEvent(new Event("finish-old")));
  await expect(page.locator(".compare img")).toHaveCount(2);
  await expect(metrics).toContainText("90.0");
  expect(await page.evaluate(() => sessionStorage.getItem("cancelled"))).toBe("yes");
  expect(await page.evaluate(() => sessionStorage.getItem("frames"))).toBe("/samples/A.mp4|/samples/A.mp4.trial|/samples/B.mp4|/samples/B.mp4.trial|");
  await page.getByRole("radio", { name: "5 秒", exact: true }).click();
  await expect(metrics).toHaveCount(0);
});

test("sampled trial and explicit quality selection leave queued snapshots untouched", async ({ page }) => {
  await stagePair(page);
  const snapshot = await page.evaluate(() => Object.values(window.__fe.getState().jobs).map(j => j.spec));
  await page.getByRole("radio", { name: "高画质" }).click();
  await page.getByRole("button", { name: "试压", exact: true }).click();
  const dialog = page.locator(".dialog");
  await dialog.locator('[data-value="multi"]').click();
  await dialog.locator(".trial-run").click();
  await expect(dialog.locator(".metric-grid")).toContainText("整片预估耗时");
  expect(await page.evaluate(() => JSON.parse(sessionStorage.getItem("trial-request")!))).toMatchObject({mode:"multi", duration:10});
  await dialog.locator('[data-value="2"]').click();
  await expect(dialog.locator('[data-value="2"]')).toBeChecked();
  await expect(dialog.locator(".compare img")).toHaveCount(2);
  await dialog.locator('[data-value="recommend"]').click();
  await expect(dialog.locator(".compare")).toHaveCount(0);
  await dialog.locator(".trial-run").click();
  await expect(dialog.locator("tbody tr")).toHaveCount(3);
  await expect(dialog.locator('[data-chosen="true"]')).toContainText("均衡");
  expect(await page.evaluate(() => window.__fe.getState().settings!.video.level)).toBe(25);
  await dialog.getByRole("button", { name:"应用到全部待处理文件" }).click();
  await expect(page.locator('.inspector [data-value="balanced"]').first()).toBeChecked();
  expect(await page.evaluate(() => Object.values(window.__fe.getState().jobs).map(j => j.spec))).toEqual(snapshot);
  await page.locator(".start-bar button").click();
  const jobs = await page.evaluate(() => JSON.parse(sessionStorage.getItem("batch")!));
  expect(jobs).toHaveLength(2);
  for (const job of jobs) expect(job.settings.video).toMatchObject({level:50,rate:{kind:"level"}});
});

test("target-size trial separates planned file size from measured sample data", async ({page}) => {
  await stagePair(page);
  await page.evaluate(() => window.__fe.getState().updateSettings(s => {
    s.video.rate = { kind: "targetSize", megabytes: 3, twoPass: true };
  }));
  await page.getByRole("button", { name: "试压", exact: true }).click();
  await page.locator('.dialog [data-value="multi"]').click();
  await page.locator(".trial-run").click();
  await expect(page.locator(".dialog")).toContainText("按视频和音频码率估算");
  await expect(page.locator(".metric-grid")).toContainText("样片体积");
  await page.locator('.dialog [data-value="recommend"]').click();
  await expect(page.locator(".trial-run")).toBeDisabled();
  await page.keyboard.press("Escape");
  expect(await page.evaluate(() => window.__fe.getState().settings!.video.rate)).toEqual({kind:"targetSize",megabytes:3,twoPass:true});
});

test("missed quality targets and unreadable frames warn without applying a preset", async ({ page }) => {
  await stagePair(page);
  await page.getByRole("radio", { name: "小体积" }).click();
  await page.getByRole("button", { name: "试压", exact: true }).click();
  await page.locator('.dialog [data-value="recommend"]').click();
  await page.locator(".trial-run").click();
  await expect(page.locator(".compare img")).toHaveCount(2);
  await simulateMissedGoal(page);
  await page.locator(".trial-run").click();
  await expect(page.locator(".dialog")).toContainText("没有档位");
  await expect(page.locator(".dialog")).toContainText("预计结果比原文件");
  await expect(page.locator(".dialog")).toContainText("无法读取这帧");
  await expect(page.locator(".compare img")).toHaveCount(0);
  await page.keyboard.press("Escape");
  expect(await page.evaluate(() => window.__fe.getState().settings!.video.level)).toBe(75);
});

test("eligibility, size limits and CPU retry follow the selected conversion settings", async ({ page }) => {
  await stagePair(page);
  const guard = page.getByRole("checkbox", { name: /节省比例/ });
  await expect(guard).not.toBeChecked();
  await guard.check();
  const minimum = page.getByRole("slider", {name:"最低节省比例"});
  await expect(minimum).toHaveValue("10");
  await minimum.press("ArrowRight");
  await expect(page.locator(".summary")).toContainText("11%");
  const rife = page.getByRole("checkbox", {name:/RIFE/});
  await rife.check();
  await expect(guard).toHaveCount(0);
  await expect(page.locator(".summary")).not.toContainText("11%");
  await page.getByRole("button", { name: "试压", exact: true }).click();
  await page.locator('.dialog [data-value="recommend"]').click();
  await expect(page.locator(".trial-run")).toBeDisabled();
  await expect(page.locator(".dialog .issue")).toContainText("SDR");
  await page.keyboard.press("Escape");
  await rife.uncheck();
  await page.locator('.inspector [data-value="gpu"]').click();
  const cpu = page.getByRole("checkbox", { name: /CPU/ });
  await expect(cpu).not.toBeChecked();
  await cpu.check();
  await page.locator(".start-bar button").click();
  const jobs = await page.evaluate(() => JSON.parse(sessionStorage.getItem("batch")!));
  expect(jobs[0].settings.video).toMatchObject({minSavings:11,cpuRetry:true,speed:"gpu"});
  await showRecoveryJobs(page);
  await expect(page.locator('[data-state="skipped"]')).toContainText("节省不足 10%");
  await expect(page.locator('[data-state="skipped"]').getByRole("button", {name:"打开"})).toHaveCount(0);
  await expect(page.locator(".notes").filter({hasText:"已改用 CPU"})).toContainText("完整解码");
  await page.getByRole("button", {name:"改用 CPU 重试"}).click();
  expect(await page.evaluate(() => sessionStorage.getItem("recovery"))).toBe("gpu/retryCpu");
});

test("paused batches are queued without starting other tasks", async ({ page }) => {
  await stagePair(page);
  await page.evaluate(() => window.__fe.setState(st => ({ status: { ...st.status!, paused: true } })));
  await page.getByRole("button", { name: /仅加入队列/ }).click();
  await expect(page.locator(".start-bar")).toHaveCount(0);
  expect(await page.evaluate(() => sessionStorage.getItem("pause"))).toBeNull();
  await page.getByRole("button", {name: "继续全部"}).click();
  expect(await page.evaluate(() => sessionStorage.getItem("pause"))).toBe("false");
});

test("issue counters jump to the right row and follow each media queue", async ({page}) => {
  await page.setViewportSize({width: 920, height: 620});
  await open(page);
  const nav = page.locator(".nav__item");
  await expect(nav.first()).toHaveAccessibleDescription(/失败 1/);
  for (const state of ["failed","needsInput"]) {
    const button = page.locator('[data-issue="' + state + '"]');
    await expect(button).toBeInViewport();
    await button.press("Enter");
    const row = page.locator('.item[data-state="' + state + '"]');
    await expect(row).toBeFocused();
    await expect(row).toBeInViewport();
    await page.locator(".work").evaluate(e => e.scrollTop = 0);
  }
  await page.evaluate(() => window.__fe.setState(st => {
    const failed = Object.values(st.jobs).find(j => j.state === "failed")!;
    return {jobs: {...st.jobs, [failed.id]: {...failed,
      spec: {kind:"audio", codec:"flac", input:"/samples/A.wav", streamIndex:0, output:st.settings!.output}}}};
  }));
  await expect(page.locator('[data-issue="failed"]')).toHaveCount(0);
  await expect(nav.nth(1)).toHaveAccessibleDescription("失败 1");
  await nav.nth(1).click();
  await expect(page.locator('[data-issue="failed"]')).toHaveText("失败 1");
  await expect(page.locator('[data-issue="needsInput"]')).toHaveCount(0);
});

test("smart audio chooses per track and a FLAC trial can change all eligible levels", async ({ page }) => {
  await open(page);
  await language(page, "en");
  await switchDropTarget(page, () => page.locator(".nav__item").nth(1).click());
  await stageAlbum(page);
  await page.getByRole("radio", {name:"Smart"}).click();
  await page.getByRole("checkbox", {name:"Preserve folder structure"}).check();
  const rows = page.locator(".audio-file");
  await expect(rows).toHaveCount(5);
  await expect(rows.nth(0)).toContainText("Album/Disc 1");
  await expect(rows.nth(1)).toContainText("FLAC");
  await expect(rows.nth(2)).toContainText("WavPack");
  await expect(rows.nth(3)).toContainText("Keep original");
  await expect(rows.nth(4)).toContainText("Copy track");
  const min = page.getByRole("slider", {name:"Minimum savings"});
  await expect(min).toHaveValue("0");
  await min.fill("5");
  await page.getByRole("button", {name:"FLAC trial"}).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", {name:"Run trial"}).click();
  await expect(dialog.locator("tbody tr")).toHaveCount(3);
  await dialog.getByRole("combobox").selectOption({index:2});
  await expect(dialog.locator("tbody tr").first()).toContainText("larger");
  await dialog.locator('[data-value="12"]').click();
  await dialog.getByRole("button", {name:"Apply Level 12"}).click();
  await expect(dialog).toBeHidden();
  await expect(page.locator(".summary")).toContainText("Level 12");
  await page.evaluate(async () => {
    const url = performance.getEntriesByType("resource").map(r => r.name).find(u => new URL(u).pathname === "/src/lib/api.ts");
    const { api } = await import(url!);
    api.enqueue = async (specs: unknown[], unique: boolean) => {
      sessionStorage.setItem("album", JSON.stringify({specs, unique}));
      return unique ? ["a", null, "b", "c"] : ["d"];
    };
  });
  await page.locator(".start-bar button").click();
  await expect(page.getByText(/Skipped identical tasks/)).toBeVisible();
  const {specs, unique} = await page.evaluate(() => JSON.parse(sessionStorage.getItem("album")!));
  expect(unique).toBe(true);
  expect(specs).toHaveLength(4);
  expect(specs[0]).toMatchObject({codec:"flac", flacLevel:12, minSavings:5, output:{relativeDir:"Album/Disc 1"}});
  expect(specs[1]).toMatchObject({codec:"flac", flacLevel:12});
  expect(specs[2]).toMatchObject({codec:"wavpack"});
  expect(specs[2]).not.toHaveProperty("flacLevel");
  expect(specs[3]).toMatchObject({kind:"extract", streamIndex:1, audioWorkspace:true});
  expect(specs[3]).not.toHaveProperty("minSavings");
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText("Studio.m4a");
  await page.getByRole("checkbox", {name:"Skip duplicates"}).uncheck();
  await page.locator(".start-bar button").click();
  await expect(rows).toHaveCount(0);
  const redo = await page.evaluate(() => JSON.parse(sessionStorage.getItem("album")!));
  expect(redo).toEqual({specs:[specs[1]], unique:false});
});

test("audio preferences survive a fresh bootstrap and explicit protection opt-out", async ({ page }) => {
  await open(page);
  await language(page, "en");
  await switchDropTarget(page, () => page.locator(".nav__item").nth(1).click());
  await page.evaluate(async () => {
    const url = performance.getEntriesByType("resource").map(r => r.name).find(u => new URL(u).pathname === "/src/lib/api.ts");
    const { api } = await import(url!);
    const bootstrap = api.bootstrap;
    api.configSet = async (c: unknown) => sessionStorage.setItem("profile", JSON.stringify(c));
    api.bootstrap = async () => ({...await bootstrap(), config:JSON.parse(sessionStorage.getItem("profile")!)});
  });
  await stageAlbum(page);
  await page.getByRole("radio", {name:"Smart"}).click();
  await page.getByRole("radio", {name:/Max.*12/}).click();
  await page.getByRole("checkbox", {name:"Preserve folder structure"}).check();
  const guard = page.getByRole("checkbox", {name:/Keep only outputs/});
  await guard.uncheck();
  await page.evaluate(async () => {
    const store = window.__fe;
    store.setState({ config: null });
    await store.getState().boot();
  });
  await expect(page.locator(".summary")).toContainText("Level 12");
  await expect(page.locator(".summary")).toContainText("/samples/Exports");
  await expect(page.getByRole("checkbox", {name:"Preserve folder structure"})).toBeChecked();
  await expect(guard).not.toBeChecked();
  await page.getByRole("radio", {name:"Lossy", exact:true}).click();
  await page.getByRole("radio", {name:"Smart"}).click();
  await expect(guard).not.toBeChecked();
});

test("cancelled FLAC previews never apply settings and the keyboard cannot enqueue through a dialog", async ({ page }) => {
  await open(page);
  await switchDropTarget(page, () => page.locator(".nav__item").nth(1).click());
  await stagePcm(page);
  await page.evaluate(async () => {
    const url = performance.getEntriesByType("resource").map(r => r.name).find(u => new URL(u).pathname === "/src/lib/api.ts");
    const { api } = await import(url!);
    let finish: () => void;
    api.flacTrial = async (_p: string, _s: number, id: number) => new Promise(resolve => {
      sessionStorage.setItem("started", String(id));
      finish = () => resolve({levels:[]});
    });
    api.trialCancel = async (id: number) => { sessionStorage.setItem("stopped", String(id)); finish(); };
  });
  await page.getByRole("button", { name:"FLAC 试压" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name:"开始试压" }).click();
  await page.keyboard.press("Control+Enter");
  await dialog.getByRole("button", { name:"停止" }).click();
  await expect(dialog.locator("table")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(page.locator(".audio-file")).toHaveCount(1);
  const [start, stop] = await page.evaluate(() => ["started","stopped"].map(k => sessionStorage.getItem(k)));
  expect(stop).toBeTruthy();
  expect(stop).toBe(start);
});

test("smart video samples independently, skips poor estimates and queues only checked picks", async ({page}) => {
  await stagePair(page);
  const untouched = await page.evaluate(() => {
    const s = window.__fe;
    s.setState(st => ({staged: st.staged.map((f, i) => i ? {...f, info: {...f.info!, size: 36000}} : f)}));
    return s.getState().settings!.video;
  });
  const smart = page.getByRole("button", {name:"逐文件推荐"});
  await smart.click();
  const dialog = page.getByRole("dialog");
  await dialog.getByText("试压 2 个文件").click();
  await expect(dialog.getByLabel("A.mp4")).toBeChecked();
  await expect(dialog.getByLabel("B.mp4")).not.toBeChecked();
  await expect(dialog).toContainText("预计无法节省空间");
  await dialog.getByText("应用到 1 个文件").click();
  await expect(page.locator(".summary")).toContainText("1/2");
  await expect(page.locator(".summary")).toContainText("HEVC / H.264");
  await expect(page.locator(".inspector")).toContainText("通用输出编码");
  await page.getByRole("button", {name:"恢复通用设置"}).click();
  await expect(page.locator(".summary")).not.toContainText("1/2");
  await smart.click();
  await dialog.getByText("试压 2 个文件").click();
  await dialog.getByText("应用到 1 个文件").click();
  await page.locator(".start-bar button").click();
  const [a,b] = await page.evaluate(() => JSON.parse(sessionStorage.getItem("batch")!));
  expect(a.settings.video).toMatchObject({codec:"hevc", encoder:"libx265", level:50});
  expect(b.settings.video).toEqual(untouched);
  expect(await page.evaluate(() => window.__fe.getState().settings!.video)).toEqual(untouched);
});

test("cancelling per-file suggestions suppresses late results and stops the batch", async ({page}) => {
  await stagePair(page);
  await page.evaluate(async () => {
    const url = performance.getEntriesByType("resource").map(r => r.name).find(u => new URL(u).pathname === "/src/lib/api.ts");
    const {api} = await import(url!);
    let finish: () => void;
    api.trialRun = ({path}: {path:string}) => new Promise(resolve => {
      sessionStorage.setItem("sampled", path);
      finish = () => resolve({});
    });
    api.trialCancel = async () => { finish(); };
  });
  await page.getByRole("button", {name:"逐文件推荐"}).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByText("试压 2 个文件").click();
  await dialog.getByText("停止", {exact:true}).click();
  await expect(dialog.getByText("试压 2 个文件")).toBeVisible();
  await expect(dialog.locator(".result-row")).toHaveCount(0);
  await page.keyboard.press("Escape");
  expect(await page.evaluate(() => sessionStorage.getItem("sampled"))).toBe("/samples/A.mp4");
});

test("queue filter scopes retries and history can be searched independently", async ({ page }) => {
  await stagePair(page);
  await page.evaluate(() => window.__fe.setState(st => ({
    jobs: {...st.jobs, another: {...st.jobs.j5, id:"another", name:"Another.mp4"}},
    order: [...st.order, "another"],
  })));
  const filters = page.locator(".work .filters");
  await filters.locator("select").selectOption("failed");
  await expect(page.locator('.item[data-state="failed"]')).toHaveCount(2);
  await filters.getByRole("searchbox").fill("another");
  await filters.getByText("重试失败项 (1)").click();
  expect(await page.evaluate(() => sessionStorage.getItem("retry-many"))).toBe('["another"]');
  await filters.getByText("历史记录").click();
  const history = page.getByRole("dialog");
  await expect(history.locator("details")).toHaveCount(3);
  await history.getByRole("searchbox").fill("fLac");
  await expect(history.locator("details")).toHaveCount(1);
  await history.locator("summary").click();
  await expect(history.getByText("/samples/Workshop.wav", {exact:true})).toBeVisible();
  await history.locator("select").selectOption("failed");
  await expect(history).toContainText("没有符合条件");
  await page.keyboard.press("Escape");
  await expect(filters.getByRole("searchbox")).toHaveValue("another");
  await page.locator('[data-issue="needsInput"]').click();
  await expect(page.locator('.item[data-state="needsInput"]')).toBeFocused();
  await expect(filters.getByRole("searchbox")).toHaveValue("");
});

test("audio A/B uses one clock, switches without seeking and closes its audio context", async ({page}) => {
  await open(page);
  await loadSample(page);
  await captureAudioJobs(page);
  await switchDropTarget(page, () => page.locator(".nav__item").nth(1).click());
  await stagePcm(page);
  await page.evaluate(() => {
    const begin = AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start = function (when = 0, offset = 0) {
      sessionStorage.setItem("ab-start", (sessionStorage.getItem("ab-start") ?? "") + when + "_" + offset + "|");
      begin.call(this, when, offset);
    };
    const close = AudioContext.prototype.close;
    AudioContext.prototype.close = function () {
      sessionStorage.setItem("ab-closed", "yes");
      return close.call(this);
    };
  });
  await page.locator(".start-bar button").click();
  await page.getByRole("button", { name:"对比试听" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", {name:"播放"}).click();
  const progress = () => dialog.getByRole("slider").evaluate(e => Number((e as HTMLInputElement).value));
  await expect.poll(progress).toBeGreaterThan(0.1);
  const before = await progress();
  await dialog.getByRole("radio", {name:"B 输出音轨"}).click();
  await expect.poll(progress).toBeGreaterThan(before);
  const starts = await page.evaluate(() => sessionStorage.getItem("ab-start")!.split("|").filter(Boolean));
  expect(starts).toHaveLength(2);
  expect(starts[0]).toBe(starts[1]);
  await dialog.getByRole("button", {name:"暂停"}).click();
  await dialog.getByLabel("片段起点").fill("1:05");
  await dialog.getByRole("button", {name:"载入片段"}).click();
  await expect(dialog).toContainText("1:05.0");
  expect(await page.evaluate(() => JSON.parse(sessionStorage.getItem("compare")!))).toMatchObject({start:65});
  await page.keyboard.press("Escape");
  await expect.poll(() => page.evaluate(() => sessionStorage.getItem("ab-closed"))).toBe("yes");
});

test("manual update checks work when opted out, reject malformed replies and only open the trusted page", async ({page}) => {
  let requests = 0;
  await page.route("https://api.github.com/repos/MarkYang44/FrameEase/releases/latest", r => r.fulfill({
    json: {tag_name: ++requests === 1 ? "v0.1.9" : requests === 2 ? "v9.0.0" : "v8/invalid", html_url: "https://example.com/",
      assets:[{name:"FrameEase_9.0.0_aarch64.dmg", browser_download_url:"https://example.com/"}]},
    headers: {"access-control-allow-origin":"*"},
  }));
  await open(page);
  await language(page, "en");
  await page.evaluate(async () => {
    const url = performance.getEntriesByType("resource").map(r => r.name).find(u => new URL(u).pathname === "/src/lib/api.ts");
    const {api} = await import(url!);
    api.openRelease = async (...args: string[]) => sessionStorage.setItem("open-release", JSON.stringify(args));
  });
  await page.getByRole("checkbox", {name:"Check for updates daily"}).uncheck();
  expect(await page.evaluate(() => window.__fe.getState().config?.autoUpdateCheck)).toBe(false);
  const check = page.getByRole("button", {name:"Check now"});
  await check.click();
  await expect(page.getByText("FrameEase is up to date")).toBeVisible();
  await check.click();
  await expect(page.getByText("FrameEase v9.0.0 is available")).toBeVisible();
  await page.getByRole("button", {name:"Download DMG"}).click();
  expect(await page.evaluate(() => sessionStorage.getItem("open-release"))).toBe('["FrameEase_9.0.0_aarch64.dmg"]');
  await page.getByRole("button", {name:"Download on GitHub"}).click();
  expect(await page.evaluate(() => sessionStorage.getItem("open-release"))).toBe("[]");
  await check.click();
  await expect(page.getByText(/Couldn’t reach GitHub/)).toBeVisible();
  await expect(page.getByRole("button", {name:"Download DMG"})).toHaveCount(0);
  expect(requests).toBe(3);
});
