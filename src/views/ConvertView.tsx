import { useState } from "react";
import { toast } from "sonner";
import { FlaskConical, Undo2 } from "lucide-react";
import { api, pickPaths, VIDEO_EXTENSIONS } from "../lib/api";
import { bytes, clock, codecLabel, fileName, fps, middleTruncate } from "../lib/format";
import { notice, t } from "../lib/i18n";
import { offerAac, type Staged, useStore } from "../lib/store";
import { Button, Chip, IconButton } from "../components/ui";
import { SmartVideo, pickLabel } from "./SmartVideo";
import { Inspector } from "./Inspector";
import { MediaWorkspace } from "./MediaWorkspace";
import { StagedRowActions } from "./Queue";
import { TrialDialog } from "./Trial";

export function ConvertView() {
  const staged = useStore((st) => st.staged);
  const addPaths = useStore((st) => st.addPaths);
  const [trialOpen, setTrialOpen] = useState(false);

  return (
    <>
      <MediaWorkspace
        kind="convert"
        count={staged.length}
        pickFiles={() => pickPaths({ multiple: true, filters: [
          { name: t("common.video"), extensions: VIDEO_EXTENSIONS },
          { name: t("common.allFiles"), extensions: ["*"] },
        ] })}
        addPaths={addPaths}
        inspector={<Inspector />}
        toolbar={staged.some(s => s.info) && <div className="row row--wrap trial-actions">
          <SmartVideo />
          <Button variant="ghost" onClick={e => { e.currentTarget.focus(); setTrialOpen(true); }}>
            <FlaskConical size={15} /> {t("staged.trial")}
          </Button>
        </div>}
      >
        {staged.length > 0 && <StagedSection />}
      </MediaWorkspace>
      <TrialDialog open={trialOpen} onClose={() => setTrialOpen(false)} />
    </>
  );
}

function StagedSection() {
  const staged = useStore((st) => st.staged);
  const clear = useStore((st) => st.clearStaged);
  const start = useStore((st) => st.startStaged);
  const submitting = useStore(st => st.submitting);
  const paused = useStore(st => st.status?.paused);
  const settings = useStore((st) => st.settings);
  const ready = staged.filter((s) => s.info).length;
  const withIssues = staged.filter((s) => s.preview && !s.preview.ok && s.preview.issues.length).length;
  const useAac = useStore(offerAac);
  const startLabel = paused ? (useAac ? "staged.queueAac" : "staged.queue") : (useAac ? "staged.startAac" : "staged.start");
  // Fixes offered for any staged file, applied to the shared settings in one click.
  const fixes = Array.from(new Set(staged.flatMap((s) => s.preview?.issues.flatMap((i) => i.fixes.map((f) => f.id)) ?? [])));

  const applyFix = async (fix: string) => {
    if (!settings) return;
    try {
      const next = await api.applyFix(settings, fix);
      useStore.getState().updateSettings((s) => Object.assign(s, next));
    } catch (e) {
      toast.error(String(e));
    }
  };

  return (
    <section aria-label={t("staged.title")}>
      <div className="section__head">
        <span className="section__title">{t("staged.title")}</span>
        <span className="section__meta">
          {t("staged.fileCount", { n: staged.length })}{withIssues ? t("staged.needsAttention", { n: withIssues }) : ""}
        </span>
        <span className="grow" />
        <Button size="sm" variant="ghost" onClick={clear}>
          {t("staged.clear")}
        </Button>
      </div>
      <div className="list">
        {staged.map((s) => (
          <StagedRow key={s.path} s={s} />
        ))}
      </div>
      <div className="start-bar">
        <Button variant="primary" size="lg" disabled={!ready || submitting} onClick={() => start().catch((e) => toast.error(String(e)))}>
          {submitting ? t("staged.submitting") : t(startLabel, { n: ready })}
        </Button>
        <span className="small muted grow">
          {paused && t("staged.pausedHint")} {useAac ? t("staged.aacHint") : !paused && t("staged.startHint")}
        </span>
      </div>
      {fixes.length > 0 && (
        <div className="row row--wrap" style={{ marginTop: "var(--space-10)" }}>
          <span className="small muted">{t("staged.fixAll")}</span>
          {fixes.map((f) => (
            <Button key={f} size="sm" onClick={() => applyFix(f)}>
              {t(`fix.${f}`)}
            </Button>
          ))}
        </div>
      )}
    </section>
  );
}

function StagedRow({ s }: { s: Staged }) {
  const v = s.info?.video.find((x) => !x.attachedPic);
  const p = s.preview;
  const dot = s.loading ? "dot dot--run" : s.error ? "dot dot--bad" : p && !p.ok ? "dot dot--ask" : "dot dot--ok";
  return (
    <div className="item">
      <div className="item__main">
        <span className={dot} aria-hidden />
        <div style={{ minWidth: 0 }}>
          <div className="item__name" title={s.path}>
            {middleTruncate(fileName(s.path), 64)}
          </div>
          <div className="item__sub">
            {s.loading && <span>{t("staged.probing")}</span>}
            {s.error && <span className="bad-text">{notice("err", { code: s.error })}</span>}
            {s.info && (
              <span className="chips">
                {v && <Chip>{codecLabel(v.codec)}</Chip>}
                {v && (
                  <Chip>
                    {v.rotation % 180 === 90 ? `${v.height}×${v.width}` : `${v.width}×${v.height}`}
                  </Chip>
                )}
                {v?.fps ? <Chip>{v.vfr ? t("staged.vfr", { fps: fps(v.fps) }) : fps(v.fps)}</Chip> : null}
                {v?.bitDepth && v.bitDepth > 8 ? <Chip>{v.bitDepth}-bit</Chip> : null}
                {v && v.hdr !== "sdr" ? <Chip tone="run">{v.hdr === "pq" ? "HDR10/PQ" : "HLG"}</Chip> : null}
                <Chip>{clock(s.info.duration)}</Chip>
                <Chip>{bytes(s.info.size)}</Chip>
                <Chip>{s.info.audio.length ? t("media.audioCount", { n: s.info.audio.length }) : t("media.noAudio")}</Chip>
                {s.info.subtitles.length > 0 && <Chip>{t("media.subtitleCount", { n: s.info.subtitles.length })}</Chip>}
              </span>
            )}
          </div>
          {s.pick && (
            <div className="item__sub">
              <Chip tone="accent">{pickLabel(s.pick)}</Chip>
              <IconButton label={t("smart.reset")} onClick={() => useStore.getState().setPicks(new Map([[s.info!, undefined]]))}>
                <Undo2 size={14} />
              </IconButton>
            </div>
          )}
          {p?.ok && p.plannedOutput && (
            <div className="item__sub" title={p.plannedOutput}>
              <span>→ {middleTruncate(fileName(p.plannedOutput), 56)}</span>
              {p.summary?.estSize && p.summary.estReliability !== "unknown" ? <span>{t("common.approx", { value: bytes(p.summary.estSize) })}</span> : null}
            </div>
          )}
        </div>
        <div className="item__actions">
          <StagedRowActions path={s.path} />
        </div>
      </div>
      {p && !p.ok && p.issues.length > 0 && (
        <div className="item__issues">
          {p.issues.map((iss, i) => (
            <div className="issue" key={i}>
              {notice("issue", iss)}
            </div>
          ))}
        </div>
      )}
      {p?.ok && p.warnings.length > 0 && (
        <div className="notes">
          {p.warnings.map((w, i) => (
            <span key={i}>· {notice("warn", w)}</span>
          ))}
        </div>
      )}
    </div>
  );
}
