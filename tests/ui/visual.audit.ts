import { expect, test, type Page } from "@playwright/test";
import { mkdirSync, writeFileSync } from "node:fs";
import { appearance, captureAudioJobs, loadSample, showRecoveryJobs, simulateMissedGoal, stageAlbum, stagePcm, switchDropTarget } from "./sample";
import tokens from "../../design/tokens.json" with { type: "json" };

type Capture = { file: string; issues: string[] };
const { desktop, tablet, wide } = tokens.breakpoints;
const sizes = [
  [1280, 820], [desktop, 620], [768, 1024], [390, 844], [320, 568],
];
const modes = [["zh-CN", "light"], ["en", "dark"]] as const;
type Mode = readonly [typeof modes[number][0], typeof modes[number][1]];

async function closeNotification(page: Page) {
  const toast = page.locator('[data-sonner-toast][data-visible="true"]').first();
  await expect(toast).toBeVisible();
  await toast.locator("[data-close-button]").click();
  await expect(toast).toBeHidden();
}

// Check scroll containers as well as the viewport. A clipped panel can mask a page-level pass.
async function inspect(page: Page, mode?: Mode) {
  return page.evaluate(async expected => {
    await document.fonts.ready;
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const issues = new Set<string>();
    const { lang, dataset } = document.documentElement;
    if (expected && (lang !== expected[0] || dataset.theme !== expected[1])) {
      issues.add(`Unexpected preview mode: ${lang} ${dataset.theme}`);
    }
    const nodes = (s: string) => [...document.querySelectorAll<HTMLElement>(s)].filter(e => e.offsetWidth);
    const label = (e: Element) => e.classList[0] || e.tagName;
    const groups = ".app,.main,.convert,.pane-switch,.work,.page,.inspector,.summary,.item,.block,.row,.dialog,.menu,.table,.kv,.seg,.checks,.toolbar,.queue-controls,.section__head,.audio-file,.audio-file__source,.dialog__actions,.item__main,.details,.nav,.banner,.drop,.flac-trial,.batch-progress";
    for (const e of [document.documentElement, ...nodes(groups + ",button,.chip,.field,.item__actions,.result-row,.result-list")]) {
      const dx = e.scrollWidth - e.clientWidth;
      if (dx > 1) issues.add(label(e) + " overflow " + dx + "px");
      if (e.matches("button,.chip,.app,.nav,.drop,.pane-switch") && e.scrollHeight > e.clientHeight + 1)
        issues.add(label(e) + " clipped vertically");
    }
    for (const el of nodes("button,select,input,.dialog,.menu,.table,.seg,.summary,.nav,.page__title")) {
      const r = el.getBoundingClientRect();
      if (el.closest(".drop")) {
        const container = el.closest(".drop")!.getBoundingClientRect();
        if (r.top < container.top || r.bottom > container.bottom) issues.add("Action outside drop area");
      }
      if (r.left < -1 || r.right > innerWidth + 1) issues.add(label(el) + " outside viewport");
      if (el.matches(".dialog,.menu,.nav") && (r.top < -1 || r.bottom > innerHeight + 1))
        issues.add(label(el) + " outside height");
    }
    for (const group of nodes(".toolbar,.queue-controls,.section__head,.item__actions,.row,.nav,.dialog__actions,.seg,.item__main")) {
      const boxes = [...group.children].filter(el => !el.matches(".seg__thumb") && el.getClientRects().length)
        .map(el => el.getBoundingClientRect()).filter(r => r.width > 1 && r.height > 1);
      boxes.forEach((a, i) => {
        if (boxes.slice(i + 1).some(b => Math.min(a.right,b.right)-Math.max(a.left,b.left) > 1 &&
          Math.min(a.bottom,b.bottom)-Math.max(a.top,b.top) > 1)) issues.add(label(group) + " overlapping children");
      });
    }
    return [...issues];
  }, mode);
}

function report(dir: string, captures: Capture[]) {
  writeFileSync(dir + "/report.json", JSON.stringify(captures, null, 2));
  writeFileSync(dir + "/index.html", `<!doctype html><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>FrameEase · Visual review</title>
<style>body{font:14px system-ui;background:#f5f5f7;padding:1rem}main{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,420px),1fr));gap:24px}img{max-width:100%;max-height:70vh;border-radius:9px;box-shadow:0 2px 10px #0002}strong{color:#af2034}a{display:block;color:inherit;text-decoration:none}p{font-weight:600}</style>
<h1>FrameEase · Visual review</h1><p>${captures.length} screenshots · ${captures.filter(c => c.issues.length).length} flagged · Select a screenshot for full size</p>
<main>${captures.map(({file,issues}) => `<a href="${file}"><p>${file}</p><strong>${issues.join(" · ")}</strong><img loading="lazy" src="${file}" alt="${file}"></a>`).join("")}</main>`);
}

test("render and inspect FrameEase layouts", async ({context}, info) => {
  const baseline = info.project.name === "before";
  const dir = "artifacts/design/" + info.project.name;
  mkdirSync(dir, {recursive:true});
  const captures: Capture[] = [];
  const errors: string[] = [];
  const capture = async (page: Page, name: string, mode?: Mode) => {
    await page.mouse.move(0, 0);
    const file = name + ".png";
    const issues = await inspect(page, mode);
    await page.screenshot({ path: dir + "/" + file, animations: "disabled" });
    captures.push({file, issues});
  };
  try {
    await Promise.all(sizes.map(async ([width, height]) => {
      const page = await context.newPage();
      await appearance(page, true);
      await page.route("https://api.github.com/repos/MarkYang44/FrameEase/releases/latest", r => r.fulfill({
        json: {tag_name: "v9.0.0", assets:[{name:"FrameEase_9.0.0_aarch64.dmg"}]},
        headers: {"access-control-allow-origin":"*"},
      }));
      page.on("pageerror", error => errors.push(error.message));
      for (const mode of modes) {
        const [locale, theme] = mode;
        const snap = (state: string) => capture(page, [width, ...mode, state].join("-"), mode);
        await page.setViewportSize({width,height});
        await page.goto("/?still");
        await page.waitForFunction(() => !!window.__fe?.getState().choice);
        const media = await loadSample(page);
        await page.evaluate(([locale, theme]) => window.__fe.getState().setConfig(c => {
          c.locale = locale; c.theme = theme;
        }), [locale, theme] as const);
        await snap("queue");
        await page.locator(".filters select").selectOption("active");
        await page.evaluate(() => window.__fe.setState(({ jobs }) => ({
          jobs: { ...jobs, j2: { ...jobs.j2, stats: { ...jobs.j2.stats, rife: { fps: 17.4, inferred: 252, depth: 3, gpu: true } } } },
        })));
        await page.locator('.item[data-state="encoding"] .stats').scrollIntoViewIfNeeded();
        await snap("rife-live");
        await page.locator(".filters select").selectOption("failed");
        await snap("filtered");
        await page.locator(".filters").getByRole("button", {name:/历史记录|History/}).click();
        await page.locator(".dialog summary").first().click();
        await snap("history");
        await page.keyboard.press("Escape");
        await page.locator(".dialog").waitFor({state:"hidden"});
        await page.locator('[data-issue="failed"]').press("Enter");
        await expect(page.locator('.item[data-state="failed"]')).toBeFocused();
        await snap("errors");
        await page.locator(".work").evaluate(e => e.scrollTop = 0);
        const nav = page.locator(".nav__item");
        const output = page.locator(".pane-switch button").last();
        const split = width < desktop;
        if (split) {
          await output.click();
          await expect(page.locator(".work")).toBeHidden();
          await snap("output");
        }
        await page.locator(".inspector [aria-haspopup=menu]").first().click();
        await page.locator('.menu[data-state="open"]').waitFor();
        await snap("presets");
        await page.keyboard.press("Escape");
        await page.locator(".menu").waitFor({state:"hidden"});
        await page.getByRole("checkbox", { name: /RIFE/ }).check();
        await page.getByRole("radio", { name: "30 fps" }).click();
        await snap("rife");
        await page.locator(".disclosure__btn").first().click();
        await page.locator(".inspector").evaluate(e => e.scrollTop = e.scrollHeight);
        await snap("advanced");
        await page.getByRole("checkbox", { name: /RIFE/ }).uncheck();
        await page.locator('.inspector [data-value="gpu"]').click();
        const cpu = page.getByRole("checkbox", { name: /CPU/ });
        await cpu.check();
        await cpu.evaluate(e => e.scrollIntoView({block:"center"}));
        await snap("gpu-retry");
        const guard = page.getByRole("checkbox", {name:/节省比例|savings goal/});
        await guard.check();
        await guard.evaluate(e => e.scrollIntoView({block:"center"}));
        await snap("minimum");
        await page.locator(".inspector").evaluate(e => e.scrollTop = 0);
        if (split) await page.locator(".pane-switch button").first().click();
        await page.locator('.item[data-state="done"] [aria-expanded]').first().click();
        await snap("details");
        await page.locator('.item[data-state="done"] [aria-expanded]').first().click();
        await page.locator(".work").evaluate(e => e.scrollTop = 0);
        await page.evaluate(media => {
          window.__fe.setState({ staged: [{path: media.path, info: media, loading: false, preview: null, error: null}] });
        }, media);
        await snap("staged");
        await page.locator(".toolbar").getByRole("button", {name:/逐文件推荐|Per-file/}).click();
        await page.locator(".dialog__actions .btn--primary").click();
        await page.locator(".dialog .result-row").waitFor();
        await snap("smart-video");
        await page.locator(".dialog__actions .btn--primary").click();
        await page.locator(".dialog").waitFor({state:"hidden"});
        await snap("smart-picked");
        await page.getByRole("button", {name:/恢复通用设置|Use defaults/}).click();
        await page.evaluate(() => window.__fe.setState(s => ({ status: { ...s.status!, paused: true } })));
        await snap("paused");
        await page.evaluate(() => window.__fe.setState(s => ({ status: { ...s.status!, paused: false } })));
        await page.locator(".toolbar button:last-child").click();
        await page.locator(".dialog").waitFor();
        await snap("trial");
        await page.locator('.dialog [data-value="multi"]').click();
        await page.locator(".trial-run").click();
        await page.locator(".compare img").first().waitFor();
        await snap("sampled");
        await page.locator('.dialog [data-value="recommend"]').click();
        await page.locator(".trial-run").click();
        await page.locator(".trial-table").waitFor();
        await page.locator(".dialog").evaluate(e => e.scrollTop = 0);
        await snap("recommend");
        await page.locator(".suggestions").evaluate(e => e.scrollIntoView({block:"start"}));
        await snap("recommended-sizes");
        await page.locator(".compare img").first().waitFor();
        await page.locator(".dialog").evaluate(e => e.scrollTop = e.scrollHeight);
        await snap("compare");
        await simulateMissedGoal(page);
        await page.locator(".trial-run").click();
        await page.getByText(/无法读取这帧|Couldn’t load this frame/).waitFor();
        await page.locator(".dialog").evaluate(e => e.scrollTop = 0);
        await snap("quality-warning");
        await page.keyboard.press("Escape");
        await page.locator(".dialog").waitFor({state:"hidden"});
        await loadSample(page);
        await page.evaluate(() => window.__fe.getState().updateSettings(s => {
          s.video.rate = {kind:"targetSize", megabytes:3, twoPass:false};
        }));
        await page.locator(".toolbar button:last-child").click();
        await page.locator('.dialog [data-value="multi"]').click();
        await page.locator(".trial-run").click();
        const budget = page.getByText(/按视频和音频码率估算|planned video and audio bitrates/);
        await page.locator(".compare img").first().waitFor();
        await budget.evaluate(e => e.scrollIntoView({block:"center"}));
        await snap("bitrate-budget");
        await page.keyboard.press("Escape");
        await page.locator(".dialog").waitFor({state:"hidden"});
        await page.evaluate(() => window.__fe.getState().updateSettings(s => {
          s.video.rate = {kind:"level"};
        }));
        await showRecoveryJobs(page);
        await page.locator('.item[data-state="failed"]').first().evaluate(e => e.scrollIntoView({block:"start"}));
        await snap("recovery");
        await page.locator('.item[data-state="skipped"]').first().evaluate(e => e.scrollIntoView({block:"start"}));
        await snap("skipped");
        for (const [index, view] of ["audio","trim","mux","info","settings"].entries()) {
          const selectView = () => nav.nth(index + 1).click();
          if (view === "settings") await selectView();
          else await switchDropTarget(page, selectView);
          if (view === "audio") {
            await expect(page.locator(".drop")).toBeVisible();
            await snap("audio-empty");
            await page.evaluate(() => window.__fe.getState().dropHandler?.([
              "/samples/Studio recording - chapter 001.mp4", "/samples/" + "Stereo sound field - ".repeat(5) + "002.mkv",
            ]));
            await expect(page.locator(".audio-file").first()).toContainText("001.mp4");
            await snap("audio");
            if (split) {
              await output.click();
              await snap("audio-output");
            }
            await page.getByRole("radio", { name: locale === "en" ? "Lossless" : "无损压缩", exact: true }).click();
            await expect(page.getByRole("radio", { name: "WavPack" })).toBeChecked();
            await snap("audio-lossless");
            await page.locator(".inspector").evaluate(e => e.scrollTop = e.scrollHeight);
            await snap("audio-summary");
            if (split) await page.locator(".pane-switch button").first().click();
            await captureAudioJobs(page);
            await page.locator(".start-bar button").click();
            await page.locator('.work [data-state="done"] [aria-expanded]').first().click();
            await page.locator(".work").evaluate(e => e.scrollTop = e.scrollHeight);
            const toast = page.locator('[data-sonner-toast][data-visible="true"]').first();
            await expect(toast).toBeVisible();
            if (width < tablet) {
              await expect.poll(async () => {
                const box = await toast.boundingBox();
                return box && box.y + box.height;
              }).toBeLessThanOrEqual((await page.locator(".nav").boundingBox())!.y);
            } else if (!split) {
              const box = (await toast.boundingBox())!;
              expect(box.x + box.width).toBeLessThanOrEqual((await page.locator(".inspector").boundingBox())!.x);
            }
            await snap("audio-queue");
            await closeNotification(page);
            await page.getByRole("button", {name:/对比试听|Compare audio/}).first().click();
            await page.locator(".dialog .seg button").last().click();
            await snap("audio-compare");
            await page.keyboard.press("Escape");
            await page.locator(".dialog").waitFor({state:"hidden"});
            await stagePcm(page);
            await page.locator(".work").evaluate(e => e.scrollTop = 0);
            if (split) await output.click();
            await page.getByRole("radio", { name: "FLAC", exact: true }).click();
            const level = page.getByRole("radio", {name: /高压缩.*8|High.*8/});
            await expect(level).toBeChecked();
            await page.locator(".inspector").evaluate(e => e.scrollTop = 0);
            await level.scrollIntoViewIfNeeded();
            await snap("audio-flac");
            await page.getByRole("radio", {name: /极限压缩.*12|Max.*12/}).click();
            await page.locator(".inspector").evaluate(e => e.scrollTop = e.scrollHeight);
            await expect(page.locator(".summary")).toContainText("Level 12");
            await snap("audio-flac-summary");
            if (split) await page.locator(".pane-switch button").first().click();
            await page.locator(".start-bar button").click();
            const flac = page.locator(".work").getByText("Level 12", { exact: true });
            await closeNotification(page);
            await flac.evaluate(e => e.scrollIntoView({block:"center"}));
            await snap("audio-flac-queue");
            await page.evaluate(() => {
              const { jobs } = window.__fe.getState();
              const [done, active, waiting] = Object.values(jobs).filter(j => j.spec.kind === "audio");
              if (done.spec.kind !== "audio") throw new Error("Missing audio sample");
              const source = { ...Object.values(jobs).find(j => j.source)!.source!, container: "wav", video: null, size: 13_100_000 };
              const name = "Studio - chapter 001.wav";
              window.__fe.setState({jobs: {
                ...jobs,
                [done.id]: { ...done, name, spec: { ...done.spec, input: "/samples/" + name }, source, elapsedMs: 1200 },
                [active.id]: { ...active, state: "encoding", progress: 0.4, verify: null, output: null, outputSize: null },
                [waiting.id]: { ...waiting, state: "waiting", progress: 0, verify: null, output: null, outputSize: null },
              }});
            });
            const stats = page.locator(".work .batch-progress");
            await expect(stats).toContainText(/预计剩余|About .* left/);
            await stats.evaluate(e => e.scrollIntoView({block:"start"}));
            await snap("audio-progress");
            await stageAlbum(page);
            await page.locator(".work").evaluate(e => e.scrollTop = 0);
            if (split) await output.click();
            await page.locator('.inspector [data-value="smart"]').click();
            await page.getByRole("checkbox", { name: /保留文件夹结构|Preserve folder structure/ }).check();
            await page.locator(".inspector").evaluate(e => e.scrollTop = 0);
            await snap("audio-smart");
            await page.locator(".inspector").evaluate(e => e.scrollTop = e.scrollHeight);
            await snap("audio-guard");
            if (split) await page.locator(".pane-switch button").first().click();
            await snap("audio-mixed");
            await page.getByRole("button", { name: /FLAC 试压|FLAC trial/ }).click();
            await page.locator(".flac-trial .btn--primary").click();
            await page.locator(".flac-trial table").waitFor();
            await snap("audio-trial");
            await page.locator(".dialog").evaluate(e => e.scrollTop = e.scrollHeight);
            await snap("audio-apply");
            await page.keyboard.press("Escape");
            await page.locator(".dialog").waitFor({state:"hidden"});
            continue;
          }
          if (view !== "settings") {
            await page.evaluate(() => window.__fe.getState().dropHandler?.(["/samples/Studio recording - chapter 001.mp4"]));
            await expect(page.locator(".page__inner")).toContainText("001.mp4");
            if (view === "trim") await page.locator(".frame img").first().waitFor();
          }
          await snap(view);
          if (view === "mux") {
            await switchDropTarget(page, () => page.getByRole("tab").last().click());
            await page.evaluate(() => window.__fe.getState().dropHandler?.(["/samples/input.mp4"]));
            await page.locator(".table").waitFor();
            await snap("extract");
          }
          if (view === "settings") {
            await page.getByRole("button", {name:/^(检查更新|Check now)$/}).click();
            await page.getByText(/v9\.0\.0/).waitFor();
            await page.locator(".page").evaluate(e => e.scrollTop = e.scrollHeight);
            await snap("appearance");
          }
        }
        await page.evaluate(() => window.__fe.setState({staged:[],order:[],jobs:{},status:null}));
        await nav.first().click();
        await expect(page.locator(".drop")).toBeVisible();
        await snap("empty");
        if (!baseline && locale === "zh-CN") {
          await page.evaluate(() => {
            const state = window.__fe.getState();
            state.setConfig(c => { c.theme = "dark"; });
            state.updateSettings(s => {
              s.video.mode = "copy";
              s.output.container = "mkv";
              s.subtitles.mode = "none";
              s.audio.onIncompatible = "transcode";
            });
          });
          await capture(page, width + "-zh-CN-dark-stream-copy", [locale, "dark"]);
        }
      }
      await page.close();
    }));
    if (!baseline) {
      const page = await context.newPage();
      const emulate = await appearance(page, true);
      page.on("pageerror", error => errors.push(error.message));
      await page.goto("/?still");
      await page.waitForFunction(() => !!window.__fe?.getState().choice);
      expect(await page.evaluate(() => matchMedia("(prefers-reduced-motion: reduce)").matches)).toBe(true);
      for (const width of [tablet-1,tablet,desktop-1,wide-1,wide]) {
        await page.setViewportSize({width,height:620});
        await capture(page, width+"-boundary");
      }
      // Exercise Windows presentation with the same jobs, without a backend.
      await page.evaluate(() => window.__fe.setState(s => ({ app: { ...s.app!, platform: "windows" } })));
      for (const [width, height] of sizes.slice(0, 2)) {
        await page.setViewportSize({width, height});
        for (const mode of modes) {
          await page.evaluate(([locale, theme]) => window.__fe.getState().setConfig(c => {
            c.locale = locale; c.theme = theme;
          }), mode);
          const snap = (state: string) => capture(page, [width, ...mode, "windows", state].join("-"), mode);
          await snap("queue");
          await page.locator(".inspector [aria-haspopup=menu]").first().click();
          await page.locator('.menu[data-state="open"]').waitFor();
          await snap("presets");
          await page.keyboard.press("Escape");
          await page.locator(".menu").waitFor({state:"hidden"});
          await page.evaluate(() => window.__fe.setState({closeRequest: 2}));
          await page.locator(".dialog").waitFor();
          await snap("confirm");
          await page.keyboard.press("Escape");
          await page.locator(".dialog").waitFor({state:"hidden"});
        }
      }
      await page.setViewportSize({width: 1280, height: 820});
      await emulate({forced: true});
      await capture(page, "1280-en-dark-windows-contrast", modes[1]);
      await page.locator(".inspector [aria-haspopup=menu]").first().press("Enter");
      await page.locator('.menu[data-state="open"]').waitFor();
      await capture(page, "1280-en-dark-windows-contrast-menu", modes[1]);
      await page.keyboard.press("Escape");
      await page.locator(".menu").waitFor({state:"hidden"});
      await emulate();
      await page.evaluate(() => window.__fe.setState({order:[],jobs:{},status:null}));
      await capture(page, "1280-en-dark-windows-empty", modes[1]);
      await page.evaluate(() => window.__fe.setState(s => ({ app: { ...s.app!, platform: "macos" } })));
      await emulate({contrast: true});
      await capture(page, "1280-en-dark-contrast", modes[1]);
      await emulate();
      await page.locator(".nav__item").last().click();
      await page.getByRole("checkbox", {name: "Reduce transparency"}).check();
      await page.locator(".nav__item").first().click();
      await page.locator(".drop").waitFor();
      await capture(page, "1280-en-dark-solid", modes[1]);
      await page.setViewportSize({width: 390, height: 844});
      await capture(page, "390-en-dark-solid", modes[1]);
      await page.close();
    }
  } finally {
    report(dir, captures.sort((a,b) => a.file.localeCompare(b.file)));
  }
  const failed = captures.filter(c => c.issues.length);
  console.log(`${captures.length} captures, ${failed.length} flagged. See ${dir}/index.html`);
  expect(errors).toEqual([]);
  if (!baseline) expect(failed.slice(0,3)).toEqual([]);
});
