import { isAudioJob } from "./lib/batch";
import { useEffect } from "react";
import { toast, Toaster } from "sonner";
import { modalOpen } from "./components/ui";
import appIcon from "../src-tauri/icons/64x64.png";
import { Music, Film, Info, Layers, Scissors, Settings2, Wand2 } from "lucide-react";
import { inTauri, onFileDrop, pickPaths, viaBridge, VIDEO_EXTENSIONS } from "./lib/api";
import { t, useLocale } from "./lib/i18n";
import { useShallow } from "zustand/react/shallow";
import { queueCounts, selectOrdered, type View, useStore } from "./lib/store";
import { AudioView, pickAudio, isAudioFile } from "./views/AudioView";
import { ConvertView } from "./views/ConvertView";
import { useUpdateCheck } from "./views/Updates";
import { CloseDialog, SettingsView, SetupView } from "./views/SettingsView";
import { InfoView, MuxView, TrimView } from "./views/Tools";

const NAV: { view: View; icon: typeof Film; key: string }[] = [
  { view: "convert", icon: Wand2, key: "nav.convert" },
  { view: "audio", icon: Music, key: "nav.audio" },
  { view: "trim", icon: Scissors, key: "nav.trim" },
  { view: "mux", icon: Layers, key: "nav.mux" },
  { view: "info", icon: Info, key: "nav.info" },
];

function Nav() {
  const view = useStore((st) => st.view);
  const audio = useStore(useShallow(st => queueCounts(selectOrdered(st).filter(isAudioJob))));
  const video = useStore(useShallow(st => queueCounts(selectOrdered(st).filter(j => !isAudioJob(j)))));
  const setView = useStore((st) => st.setView);
  const version = useStore((st) => st.app?.version);
  const item = (v: View, Icon: typeof Film, label: string) => {
    const counts = v === "convert" ? video : v === "audio" ? audio : null;
    const issues = counts ? counts.failed + counts.needsInput : 0;
    const badge = issues || counts?.running;
    const description = counts && (["running", "needsInput", "failed"] as const)
      .filter(k => counts[k]).map(k => t(`queue.${k}`, { n: counts[k] })).join(t("common.listSeparator"));
    return (
      <button key={v} type="button" className="nav__item" aria-label={label} aria-description={description || undefined}
        aria-current={view === v ? "page" : undefined} onClick={() => setView(v)} title={description ? label + " · " + description : label}>
        <Icon size={19} strokeWidth={1.7} />
        <span className="nav__label">{label}</span>
        {badge ? <span aria-hidden className="nav__badge" data-issues={!!issues}>{badge > 99 ? "99+" : badge}</span> : null}
      </button>
    );
  };
  return (
    <nav className="nav" aria-label={t("nav.label")}>
      <div className="nav__brand" aria-hidden>
        <img src={appIcon} alt="" />
        <span>FrameEase</span>
      </div>
      {NAV.map((n) => item(n.view, n.icon, t(n.key)))}
      <div className="nav__spacer" />
      {item("settings", Settings2, t("nav.settings"))}
      {version ? (
        <div className="nav__version selectable" title={`FrameEase ${version}`}>
          v{version}
        </div>
      ) : null}
    </nav>
  );
}

export default function App() {
  useLocale();
  useUpdateCheck();
  const init = useStore((st) => st.init);
  const view = useStore((st) => st.view);
  const dropActive = useStore((st) => st.dropActive);
  const theme = useStore((st) => st.config?.theme ?? "system");

  useEffect(() => {
    useStore.getState().boot().catch(() => {});
  }, []);

  useEffect(() => {
    let off: (() => void) | undefined;
    onFileDrop({
      over: () => useStore.setState({ dropActive: !modalOpen() }),
      leave: () => useStore.setState({ dropActive: false }),
      drop: (paths) => {
        useStore.setState({ dropActive: false });
        const st = useStore.getState();
        if (st.init.kind !== "ready" || modalOpen()) return;
        if (st.view === "convert" && paths.length && paths.every(isAudioFile)) {
          useStore.setState({ view: "audio", pendingAudio: paths });
        } else if (st.dropHandler) st.dropHandler(paths);
        else {
          if (st.view !== "convert") st.setView("convert");
          st.addPaths(paths);
        }
      },
    }).then((fn) => (off = fn));
    return () => off?.();
  }, []);

  useEffect(() => {
    const onKey = async (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey;
      if (!mod || e.defaultPrevented || e.repeat || modalOpen()) return;
      const st = useStore.getState();
      if (e.key.toLowerCase() === "o" && st.init.kind === "ready") {
        e.preventDefault();
        if (st.view === "audio") {
          const paths = await (e.shiftKey ? pickPaths({ directory: true, multiple: true }) : pickAudio());
          if (paths.length) st.dropHandler?.(paths);
          return;
        }
        const paths = await pickPaths(e.shiftKey ? { directory: true } : { multiple: true, filters: [{ name: t("common.video"), extensions: VIDEO_EXTENSIONS }] });
        st.setView("convert");
        st.addPaths(paths);
      } else if (e.key === ",") {
        e.preventDefault();
        st.setView("settings");
      } else if (e.key === "Enter" && st.view === "convert" && st.staged.some((s) => s.info)) {
        e.preventDefault();
        st.startStaged().catch(err => toast.error(String(err)));
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const ready = init.kind === "ready";
  return (
    <>
      <div className="app">
        <Nav />
        <main className="main">
          {!inTauri && <div className="mock-banner">{viaBridge ? t("app.bridgeBanner") : t("app.mockBanner")}</div>}
          {!ready && view !== "settings" ? (
            <SetupView />
          ) : view === "convert" ? (
            <ConvertView />
          ) : view === "audio" ? (
            <AudioView />
          ) : view === "trim" ? (
            <TrimView />
          ) : view === "mux" ? (
            <MuxView />
          ) : view === "info" ? (
            <InfoView />
          ) : (
            <SettingsView />
          )}
        </main>
        <div className="drop-overlay" data-on={dropActive} aria-hidden>
          {t(view === "audio" ? "ac.drop" : "add.dropOverlay")}
        </div>
        <CloseDialog />
      </div>
      <Toaster position="bottom-right" theme={theme === "light" || theme === "dark" ? theme : "system"} closeButton richColors
        offset={{ right: "var(--toast-right)", bottom: "var(--toast-bottom)" }}
        mobileOffset={{ bottom: "var(--toast-bottom)" }} />
    </>
  );
}
