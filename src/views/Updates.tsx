import { useEffect } from "react";
import { toast } from "sonner";
import { create } from "zustand";
import { Button, Check } from "../components/ui";
import { api, inTauri } from "../lib/api";
import { t } from "../lib/i18n";
import { useStore } from "../lib/store";
import { checkRelease, downloads, isNewer, type Release } from "../lib/updates";
import type { AppInfo } from "../lib/types";

const useRelease = create<{ release?: Release; loading?: boolean; failed?: boolean }>(() => ({}));
const open = () => api.openRelease().catch(e => toast.error(String(e)));

async function check(version: string, automatic?: AbortSignal) {
  if (useRelease.getState().loading) return;
  const controller = new AbortController();
  const cancel = () => controller.abort();
  automatic?.addEventListener("abort", cancel);
  useRelease.setState({ loading: true, failed: false });
  try {
    const release = await checkRelease(!automatic, controller);
    if (automatic?.aborted) return;
    useRelease.setState({ release });
    const { tag, cached } = release;
    if (automatic && !cached && isNewer(tag, version)) {
      toast(t("update.new", { tag }), { duration: 12000, action: { label: t("update.open"), onClick: open } });
    }
  } catch {
    if (!automatic?.aborted) useRelease.setState({ failed: true });
  } finally {
    automatic?.removeEventListener("abort", cancel);
    useRelease.setState({ loading: false });
  }
}

export function useUpdateCheck() {
  const version = useStore(s => s.config && s.config.autoUpdateCheck !== false && s.app?.version);
  useEffect(() => {
    if (!inTauri || !version) return;
    const controller = new AbortController();
    const run = () => void check(version, controller.signal);
    const start = setTimeout(run, 1500);
    const daily = setInterval(run, 86_400_000);
    return () => { clearTimeout(start); clearInterval(daily); controller.abort(); };
  }, [version]);
}

export function Updates({ app: { version, platform, arch } }: { app: AppInfo }) {
  const { loading, failed, release } = useRelease();
  const enabled = useStore(s => s.config?.autoUpdateCheck !== false);
  const newer = !loading && !failed && release && isNewer(release.tag, version);
  return <section className="block">
    <div className="block__title">{t("update.title")}</div>
    <Check checked={enabled} onChange={v => useStore.getState().setConfig(c => { c.autoUpdateCheck = v; })}>
      {t("update.auto")}
    </Check>
    <span className="small muted">{t("update.hint")}</span>
    <div className="row row--wrap">
      <Button disabled={loading} onClick={() => check(version)}>{t("update.now")}</Button>
      <span role="status" className="small">{loading ? t("update.busy") : failed ? t("update.failed")
        : newer ? t("update.new", { tag: release.tag }) : release && t("update.latest")}</span>
      {newer && downloads(release, platform, arch).map(({ kind, asset }) =>
        <Button key={kind} variant="primary" onClick={() => api.openRelease(asset).catch(e => toast.error(String(e)))}>
          {t("update." + kind)}
        </Button>)}
      {(newer || failed) && <Button onClick={open}>{t("update.open")}</Button>}
    </div>
  </section>;
}
