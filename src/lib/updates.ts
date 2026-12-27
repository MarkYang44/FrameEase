export const latestUrl = "https://api.github.com/repos/MarkYang44/FrameEase/releases/latest";
const key = "frameease.release";
const packages = { mac: "aarch64.dmg", setup: "x64-setup.exe", zip: "windows-x64-portable.zip" };
type Package = keyof typeof packages;
export type Release = { tag: string; assets: string[] };

export function downloads({ tag, assets }: Release, platform: string, arch: string) {
  const kinds: Package[] = platform === "macos" && arch === "aarch64" ? ["mac"]
    : platform === "windows" && arch === "x86_64" ? ["setup", "zip"] : [];
  if (!tag.startsWith("v")) return [];
  return kinds.map(kind => ({ kind, asset: `FrameEase_${tag.slice(1)}_${packages[kind]}` }))
    .filter(({asset}) => assets.includes(asset));
}

const stable = (tag: unknown): tag is string => typeof tag === "string" && /^v?\d{1,8}\.\d{1,8}\.\d{1,8}$/.test(tag);

export function isNewer(tag: string, current: string) {
  if (!stable(tag) || !stable(current)) return false;
  const parts = (s: string) => s.replace(/^v/, "").split(".").map(Number);
  const a = parts(tag), b = parts(current);
  return (a[0] - b[0] || a[1] - b[1] || a[2] - b[2]) > 0;
}

export async function checkRelease(manual = false, controller = new AbortController()): Promise<Release & { cached: boolean }> {
  if (!manual) {
    try {
      const saved = JSON.parse(localStorage.getItem(key) ?? "null");
      const age = Date.now() - saved?.time;
      if (age >= 0 && age < 86_400_000 && stable(saved?.tag) && Array.isArray(saved.assets))
        return { tag: saved.tag, assets: saved.assets, cached: true };
    } catch { /* An unavailable cache must not disable checks. */ }
  }
  const timer = setTimeout(() => controller.abort(), 8_000);
  try {
    const response = await fetch(latestUrl, {
      credentials: "omit", referrerPolicy: "no-referrer", cache: "no-store", redirect: "error", signal: controller.signal,
    });
    if (!response.ok) throw Error("release");
    const { tag_name: tag, draft, prerelease, assets: files } = await response.json();
    if (!stable(tag) || draft || prerelease) throw Error("release");
    const assets = Array.isArray(files) ? files.flatMap(f => typeof f?.name === "string" ? [f.name] : []) : [];
    try { localStorage.setItem(key, JSON.stringify({ tag, assets, time: Date.now() })); } catch { /* optional */ }
    return { tag, assets, cached: false };
  } finally {
    clearTimeout(timer);
  }
}
