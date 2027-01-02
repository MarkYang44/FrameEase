import { expect, test, type Page } from "@playwright/test";
import { build } from "vite";
import tauri from "../../src-tauri/tauri.conf.json" with { type: "json" };
import { appearance } from "./sample";

// Exercise the final chunk graph with the desktop CSP. A dev server will not
// catch a circular React import in an optimized bundle. Keep all files in RAM.
test("production bundle boots and the inspector responds", async ({ page }) => {
  const built = await build({ logLevel: "error", build: { write: false } });
  const bundle = Array.isArray(built) ? built[0] : built;
  if (!("output" in bundle)) throw new Error("Expected a production bundle");
  const types: Record<string, string> = { html: "text/html", js: "text/javascript", css: "text/css", png: "image/png" };
  await page.route("**/*", route => {
    const name = new URL(route.request().url()).pathname.slice(1) || "index.html";
    const file = bundle.output.find(f => f.fileName === name);
    if (!file) return route.abort();
    const source = file.type === "chunk" ? file.code : file.source;
    return route.fulfill({
      headers: { "Content-Security-Policy": tauri.app.security.csp },
      contentType: types[name.split(".").at(-1)!],
      body: typeof source === "string" ? source : Buffer.from(source),
    });
  });
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.goto("/?still");
  await expect(page.locator(".ins__value")).toBeVisible();
  await page.locator(".nav__item").nth(1).click();
  await expect(page.locator(".audio-output")).toBeVisible();
  expect(errors).toEqual([]);
});

async function open(page: Page) {
  const emulate = await appearance(page);
  await page.goto("/?still");
  await page.waitForFunction(() => !!window.__fe?.getState().choice);
  return { input: page.locator(".ins__group input[type=range]").first(), emulate };
}

test("dark import areas keep the neutral canvas and flat media icons", async ({ page }) => {
  const { emulate } = await open(page);
  await page.evaluate(() => {
    window.__fe.getState().setConfig(c => { c.theme = "dark"; });
    window.__fe.setState({ order: [], jobs: {}, status: null });
  });
  await expect(page.locator("body")).toHaveCSS("background-color", "rgb(28, 28, 30)");
  for (const [index, icon] of ["film", "music"].entries()) {
    await page.locator(".nav__item").nth(index).click();
    const glyph = page.locator(`.drop .lucide-${icon}`);
    await expect(glyph).toBeVisible();
    await expect(glyph).toHaveCSS("width", "34px");
    await expect(glyph).toHaveCSS("fill", "none");
    await expect(glyph).toHaveCSS("filter", "none");
    for (const solid of [true, false]) {
      await emulate({ solid });
      await expect(page.locator("html[data-solid]")).toHaveCount(solid ? 1 : 0);
      await expect(page.locator(".app")).toHaveCSS("background-image", "none");
      await expect(page.locator(".drop")).toHaveCSS("background-image", "none");
      await expect(page.locator(".drop")).toHaveCSS("background-color", "rgb(28, 28, 30)");
    }
  }
});

test("Mac slider lifts only while held and keeps native keys without WebGL", async ({ page }) => {
  await page.addInitScript(() => {
    const proto = HTMLCanvasElement.prototype;
    proto.getContext = new Proxy(proto.getContext, {
      apply: (fn, self, args) => /webgl/.test(args[0]) ? null : Reflect.apply(fn, self, args),
    });
  });
  const { input } = await open(page);
  const amount = () => input.evaluate(e => Number(e.parentElement!.style.getPropertyValue("--lg-lift")));
  // WebKit blurs a focused range on mousedown. Replay this in Chromium.
  await input.press("ArrowLeft");
  await expect(input).toBeFocused();
  await input.evaluate(el => el.addEventListener("mousedown", () => el.blur(), { once: true }));
  await input.hover();
  await page.mouse.down();
  await expect.poll(amount).toBeGreaterThan(0.9);
  const box = (await input.boundingBox())!;
  await page.mouse.move(box.x + box.width * .8, box.y + box.height / 2, { steps: 5 });
  await page.mouse.up();
  await expect.poll(amount).toBe(0);
  await expect(input).toBeFocused();
  const value = Number(await input.inputValue());
  expect(value).toBeGreaterThan(65);
  await input.press("ArrowLeft");
  expect(await page.evaluate(() => window.__fe.getState().settings!.video.level)).toBe(value - 1);
});

test("Windows menu focuses on first open and leaves the compact range accessible", async ({ page }) => {
  await page.setViewportSize({ width: 920, height: 620 });
  const { input } = await open(page);
  await page.evaluate(() => window.__fe.setState(s => ({ app: { ...s.app!, platform: "windows" } })));
  await expect(input).toHaveClass("slider");
  await expect(input).toBeInViewport({ ratio: 1 });
  await expect(page.locator(".work .lg-glass, .item canvas")).toHaveCount(0);
  const trigger = page.locator(".inspector [aria-haspopup=menu]").first();
  await trigger.click();
  const menu = page.getByRole("menu");
  await expect(menu.getByRole("menuitemradio").first()).toBeFocused();
  await expect(menu).toHaveCSS("backdrop-filter", /blur\(.+url\(/);
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();
  await expect(trigger).toBeFocused();
  await input.press("End");
  await expect(input).toHaveValue("100");
});

test("contrast and motion preferences change at runtime", async ({ page }) => {
  const { input: slider, emulate } = await open(page);
  await emulate({ contrast: true, motion: false });
  await expect(slider).toHaveClass("slider");
  await expect(page.locator(".summary")).toHaveCSS("backdrop-filter", "none");
  await page.locator(".nav__item").nth(1).click();
  const current = page.locator(".nav__item[aria-current]");
  await expect(current).toHaveCount(1);
  expect(await current.locator(".nav__lens").evaluate(e => e.getAnimations().length)).toBe(0);
  await emulate({ forced: true, motion: false });
  await page.locator(".nav__item").first().click();
  await slider.press("Home");
  await expect(slider).toHaveValue("0");
  const bar = page.getByRole("progressbar").first();
  await expect(bar.locator(".timeline__fill")).not.toHaveCSS("background-color",
    await bar.evaluate(el => getComputedStyle(el).backgroundColor));
});

test("the local transparency setting survives reload and honours system contrast", async ({ page }) => {
  const { input: slider, emulate } = await open(page);
  const nav = page.locator(".nav__item");
  const reduced = page.getByRole("checkbox", { name: /减少透明度|Reduce transparency/ });
  await nav.last().click();
  await reduced.check();
  await page.reload();
  await expect(slider).toHaveClass("slider");
  await page.locator(".inspector [aria-haspopup=menu]").first().click();
  await expect(page.getByRole("menu")).toHaveCSS("backdrop-filter", "none");
  await page.keyboard.press("Escape");
  await nav.last().click();
  await reduced.uncheck();
  for (const preference of [{ solid: true }, { contrast: true }]) {
    await emulate(preference);
    await expect(reduced).toBeChecked();
    await expect(reduced).toBeDisabled();
    await emulate();
    await expect(reduced).toBeEnabled();
    await expect(reduced).not.toBeChecked();
  }
  await nav.first().click();
  await expect(page.locator(".lg-slider").first()).toBeVisible();
});

test.describe("compact touch layout", () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 } });
  test("touch cancellation releases the import button without adding files", async ({ page }) => {
    await open(page);
    await page.evaluate(() => window.__fe.setState({ order: [], jobs: {}, status: null }));
    const add = page.locator(".drop").getByRole("button").first();
    await expect(add).toBeVisible();
    const box = (await add.boundingBox())!;
    const input = await page.context().newCDPSession(page);
    await input.send("Input.dispatchTouchEvent", {
      type: "touchStart", touchPoints: [{ x: box.x + box.width / 2, y: box.y + box.height / 2 }],
    });
    await expect(add).toHaveAttribute("data-pressed", "");
    await expect(add).toHaveCSS("backdrop-filter", /blur\(7px\)/);
    await input.send("Input.dispatchTouchEvent", { type: "touchCancel", touchPoints: [] });
    await expect(add).not.toHaveAttribute("data-pressed");
    await expect(add).toHaveCSS("backdrop-filter", /blur\(12px\)/);
    await expect(page.locator(".drop")).toBeVisible();
  });

  test("bottom bar leaves the last command accessible", async ({ page }) => {
    await open(page);
    await page.locator(".nav__item").nth(1).tap();
    await page.locator(".pane-switch button").last().tap();
    const pane = page.locator(".audio-output");
    const navTop = (await page.locator(".nav").boundingBox())!.y;
    const viewport = (await pane.boundingBox())!;
    expect(viewport.y + viewport.height).toBeLessThanOrEqual(navTop);
    await pane.evaluate(el => { el.scrollTop = el.scrollHeight; });
    const summary = (await pane.locator(".summary").boundingBox())!;
    expect(summary.y + summary.height).toBeLessThanOrEqual(navTop);
    const last = pane.getByRole("checkbox").last();
    const was = await last.isChecked();
    await last.tap();
    await expect(last).toBeChecked({ checked: !was });
    await page.locator(".nav__item").first().tap();
    await expect(page.locator(".work")).toBeVisible();
  });
});
