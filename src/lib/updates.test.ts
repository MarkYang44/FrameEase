import { afterEach, expect, it, vi } from "vitest";
import { checkRelease, downloads, isNewer, latestUrl } from "./updates";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("compares stable version components and rejects unrelated or unsafe tags", () => {
  expect(isNewer("v0.10.0", "0.2.0")).toBe(true);
  expect(isNewer("v1.0.0", "0.99.99")).toBe(true);
  for (const tag of ["v0.2.0", "0.1.99", "v0.3.0-beta", "v2", "v2.0.0/x", "v2.0.0\n"]) {
    expect(isNewer(tag, "0.2.0")).toBe(false);
  }
});

it("caches successful checks for one day and permits manual retry without credentials", async () => {
  const storage = new Map<string, string>();
  vi.stubGlobal("localStorage", { getItem: storage.get.bind(storage), setItem: storage.set.bind(storage) });
  const clock = vi.spyOn(Date, "now").mockReturnValue(100_000_000);
  const fetch = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ tag_name: "v0.2.1", html_url: "https://example.com/" }) });
  vi.stubGlobal("fetch", fetch);
  expect(await checkRelease()).toEqual({ tag: "v0.2.1", assets: [], cached: false });
  expect(fetch).toHaveBeenCalledWith(latestUrl, expect.objectContaining({ credentials: "omit", referrerPolicy: "no-referrer" }));
  expect((await checkRelease()).cached).toBe(true);
  expect(fetch).toHaveBeenCalledTimes(1);
  clock.mockReturnValue(186_400_001);
  expect((await checkRelease()).cached).toBe(false);
  fetch.mockResolvedValueOnce({ ok: false });
  await expect(checkRelease(true)).rejects.toThrow();
  expect((await checkRelease()).tag).toBe("v0.2.1");
  for (const bad of [{tag_name:"v9.0.0", prerelease:true}, {tag_name:"v9.0.0", draft:true}, {}, {tag_name:"file://bad"}]) {
    fetch.mockResolvedValueOnce({ok:true, json:async () => bad});
    await expect(checkRelease(true)).rejects.toThrow();
  }
});

it("offers only matching assets from the requested release for this platform", () => {
  const assets = ["FrameEase_0.2.1_windows-x64-portable.zip", "FrameEase_0.2.1_x64-setup.exe",
    "FrameEase_0.2.0_aarch64.dmg", "FrameEase_0.2.1_aarch64.dmg?external"];
  const release = { tag: "v0.2.1", assets };
  expect(downloads(release, "windows", "x86_64").map(x => x.kind)).toEqual(["setup", "zip"]);
  expect(downloads(release, "macos", "aarch64")).toEqual([]);
  assets.push("FrameEase_0.2.1_aarch64.dmg");
  expect(downloads(release, "macos", "aarch64")).toEqual([{kind:"mac", asset:assets[4]}]);
  expect(downloads(release, "macos", "x86_64")).toEqual([]);
});
