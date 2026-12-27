import { loadSample } from "./sample";
import { expect, test, type Page } from "@playwright/test";
import type { useStore } from "../../src/lib/store";
import type { MediaInfo } from "../../src/lib/types";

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
    const { toast } = await import("/node_modules/.vite/deps/sonner.js");
    toast("Layout regression check");
  });
  await expect(page.locator(".nav")).toHaveCSS("height", "1000px");
});

test("the inspector wraps long values and cannot pan horizontally", async ({ page }) => {
  await open(page);
  await page.setViewportSize({ width: 920, height: 620 });
  await page.getByRole("button", { name: "高级设置", exact: true }).click();
  await page.evaluate(async () => {
    const st = window.__fe.getState();
    window.__fe.setState({ choice: { ...st.choice!, label: "hardware_encoder_".repeat(16) } });
  });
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
  for (const view of [1, 2, 4]) {
    await page.locator(".nav__item").nth(view).click();
    await page.evaluate(() => window.__fe.getState().dropHandler?.(["/samples/input.mp4"]));
    await expect(page.locator(".page__inner")).toContainText("input.mp4");
    expect(await page.locator(".page__inner").innerText()).not.toMatch(/\p{Script=Han}/u);
    if (view === 2) {
      await page.getByRole("tab", { name: "Extract tracks" }).click();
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
  await page.evaluate(() => {
    const path = "float.mp4";
    window.__fe.setState({ staged: [{
      path, loading: false, error: null,
      info: { video: [], audio: [{ codec: "pcm_f32le" }], subtitles: [], duration: 235, size: 538000000 } as MediaInfo,
      preview: { path, ok: false, warnings: [], summary: null, plannedOutput: null, error: null,
        issues: [{ code: "audioIncompatible", params: { codec: "pcm_f32le", track: "1", container: "mp4" }, fixes: [{ id: "audioTranscode" }] }] },
    }] });
  });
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
  await page.getByTitle("音频", { exact: true }).click();
  await expect(page.getByRole("heading", { name: "音频压缩" })).toBeVisible();
  await page.evaluate(async () => {
    const url = performance.getEntriesByType("resource").map(r => r.name).find(u => new URL(u).pathname === "/src/lib/api.ts");
    const { api } = await import(url!);
    const a = { codec: "aac", duration: 10, channels: 2, bitRate: 192000 };
    api.probeFiles = async (paths: string[]) => paths.map((path, i) => ({
      path, info: { path, duration: 10, size: 500000, audio: i === 2 ? [] : [{ ...a, index: 1 }, { ...a, index: 2, channels: 6 }] },
    }));
    api.enqueue = async (specs: unknown[]) => { sessionStorage.setItem("audio-jobs", JSON.stringify(specs)); return []; };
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
  await expect(page.locator(".page")).toHaveJSProperty("scrollLeft", 0);
  await page.getByRole("button", { name: "Add to queue (2)" }).click();
  await expect(page.locator(".audio-file")).toHaveCount(1);
  const jobs = await page.evaluate(() => JSON.parse(sessionStorage.getItem("audio-jobs")!));
  expect(jobs[0]).toMatchObject({ kind: "audio", streamIndex: 2, codec: "mp3", bitrateKbps: 96 });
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
