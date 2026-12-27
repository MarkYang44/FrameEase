import { type CSSProperties, type PointerEvent, useEffect, useLayoutEffect, useRef, useState } from "react";
import { nextTrialId, api, fileSrc, on } from "../lib/api";
import { bytes, clock, fileName, humanDuration, middleTruncate } from "../lib/format";
import { notice, t } from "../lib/i18n";
import { stagedSettings, useStore } from "../lib/store";
import type { Notice, TrialMode, TrialRecommendation, TrialResult } from "../lib/types";
import { canSuggest, minimumSavings, presetForLevel, qualityText } from "../lib/video";
import { Button, Dialog, Field, Segmented, Slider, Spinner } from "../components/ui";

/** Before/after wipe: the result is clipped with clip-path inset, following the pointer. */
function Compare({ before, after }: { before: string | null; after: string | null }) {
  const ref = useRef<HTMLDivElement>(null);
  const [x, setX] = useState(50);
  const move = (e: PointerEvent) => {
    const r = ref.current?.getBoundingClientRect();
    if (!r) return;
    setX(Math.max(0, Math.min(100, ((e.clientX - r.left) / r.width) * 100)));
  };
  return (
    <div
      ref={ref}
      className="compare"
      style={{ "--x": `${x}%` } as CSSProperties}
      onPointerDown={(e) => {
        (e.target as HTMLElement).setPointerCapture(e.pointerId);
        move(e);
      }}
      onPointerMove={(e) => {
        if (e.buttons === 1) move(e);
      }}
      role="slider"
      aria-label={t("trial.compareLabel")}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(x)}
      tabIndex={0}
      onKeyDown={(e) => {
        if (e.key === "ArrowLeft") setX((v) => Math.max(0, v - 5));
        if (e.key === "ArrowRight") setX((v) => Math.min(100, v + 5));
      }}
    >
      {after && <img src={fileSrc(after)} alt={t("trial.result")} />}
      {before && <img className="compare__top" src={fileSrc(before)} alt={t("trial.original")} />}
      <div className="compare__bar" />
      <span className="compare__tag" style={{ left: "var(--space-8)" }}>
        {t("trial.original")}
      </span>
      <span className="compare__tag" style={{ right: "var(--space-8)" }}>
        {t("trial.result")}
      </span>
    </div>
  );
}

function Suggestions({ rec, single, apply }: { rec: TrialRecommendation; single: boolean; apply: () => void }) {
  const name = (level: number) => t("q." + presetForLevel(level));
  return (
    <div className="block suggestions">
      <strong role="status">{t(rec.qualityMet ? "trial.pick" : "trial.best", { name: name(rec.level) })}</strong>
      <div className={rec.qualityMet ? "small muted" : "issue"}>
        {t(rec.qualityMet ? "trial.criterion" : "trial.noMatch", { metric: rec.metric, threshold: rec.threshold })}
      </div>
      <table className="table trial-table">
        <thead><tr>
          <th scope="col">{t("trial.preset")}</th>
          <th scope="col">{t("trial.lowest", { metric: rec.metric })}</th>
          <th scope="col">{t("trial.fullSize")}</th>
          <th scope="col">{t("trial.fullTime")}</th>
        </tr></thead>
        <tbody>{rec.candidates.map(c => (
          <tr key={c.level} data-chosen={c.level === rec.level}>
            <th scope="row">{name(c.level)} <span>{qualityText(c.quality, null)}</span></th>
            <td>{c.score.toFixed(rec.metric === "VMAF" ? 2 : 4)}</td>
            <td>{bytes(c.estFullBytes)}</td>
            <td>{humanDuration(c.estEncodeSecs)}</td>
          </tr>
        ))}</tbody>
      </table>
      <div className="row row--wrap">
        <span className="small muted grow">{t(single ? "smart.skip" : "trial.scope")}</span>
        <Button variant="primary" onClick={apply}>{single ? t("smart.apply", { n: 1 }) : t("trial.apply")}</Button>
      </div>
    </div>
  );
}

export function trialError(code: string) {
  try {
    const parsed: Notice = JSON.parse(code);
    if (parsed?.code) return notice("issue", parsed);
  } catch { /* FFmpeg also returns plain diagnostic messages. */ }
  return notice("issue", { code });
}

export function TrialDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const allStaged = useStore((st) => st.staged);
  const settings = useStore((st) => st.settings);
  const staged = allStaged.filter((s) => s.info);
  const [path, setPath] = useState<string | null>(null);
  const [start, setStart] = useState(0);
  const [duration, setDuration] = useState("10");
  const [running, setRunning] = useState(false);
  const active = useRef<number | null>(null);
  const [mode, setMode] = useState<TrialMode>("single");
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [part, setPart] = useState(0);
  const [result, setResult] = useState<TrialResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [at, setAt] = useState(0);
  const [frames, setFrames] = useState<{ before: string; after: string } | "error" | null>(null);

  const file = staged.find((s) => s.path === path) ?? staged[0];
  const video = file?.info?.video.find(v => !v.attachedPic);
  const total = file?.info?.readableUntil ?? file?.info?.duration ?? video?.duration ?? 0;
  const maxStart = Math.max(0, Math.floor(total - Number(duration)));
  const from = Math.min(start, maxStart);
  const hdr = video && video.hdr !== "sdr";
  const v = settings?.video;
  const comparable = settings && canSuggest(settings, video);
  const min = settings && !file?.info?.readableUntil ? minimumSavings(settings) : null;
  const sample = result?.samples?.[part];
  const seconds = sample?.duration ?? result?.segmentSecs ?? 0;
  const rec = result?.recommendation;
  const size = file?.info?.size ?? 0;
  const est = result?.estFullBytes;
  const hasScores = result && (result.vmaf != null || result.ssim != null || result.psnr != null);

  const source = file?.path;
  useLayoutEffect(() => {
    if (!open || !source) return;
    setPath(source);
    setStart(Math.floor(total * 0.3));
  }, [open, source, total]);

  useEffect(() => {
    if (!open) return;
    const subscribed = on<[number, number, number]>("fe://trial", ([id, done, count]) => {
      if (id === active.current) setProgress({ done, total: count });
    });
    return () => { void subscribed.then(stop => stop()); };
  }, [open]);

  function cancelTrial() {
    const request = active.current;
    if (!request) return;
    active.current = null;
    void api.trialCancel(request).catch(() => {});
  }

  // Invalidate before paint. A cancelled IPC request can still resolve after
  // another file, segment or new dialog session has taken its place.
  useLayoutEffect(() => {
    setRunning(false);
    setResult(null);
    setProgress(null);
    setPart(0);
    setFrames(null);
    setError(null);
    setAt(0);
    return cancelTrial;
  }, [open, source, start, duration, mode, settings]);

  useLayoutEffect(() => {
    if (!open || !result || !source) return;
    setFrames(null);
    let alive = true;
    const timer = setTimeout(async () => {
      try {
        const [before, after] = await Promise.all([
          api.extractFrame(source, (sample?.start ?? result.start) + at, 1280, "src"),
          api.extractFrame(sample?.output ?? result.output, at, 1280, "trial"),
        ]);
        if (alive) setFrames({ before, after });
      } catch {
        if (alive) setFrames("error");
      }
    }, 120);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [open, result, sample, at, source]);

  const run = async () => {
    if (!file || !settings || active.current) return;
    const request = nextTrialId();
    active.current = request;
    setRunning(true);
    setPart(0);
    setProgress(null);
    setError(null);
    setResult(null);
    setFrames(null);
    try {
      const r = await api.trialRun({ path: file.path, settings: stagedSettings(file, settings), start: from, duration: Number(duration), metrics: true, mode, requestId: request });
      if (active.current !== request) return;
      setResult(r);
      setAt((r.samples?.[0]?.duration ?? r.segmentSecs) / 2);
    } catch (e) {
      if (active.current !== request) return;
      const code = String(e);
      if (code !== "cancelled") setError(trialError(code));
    } finally {
      if (active.current === request) {
        active.current = null;
        setRunning(false);
      }
    }
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={t("trial.title")}
      wide
    >
      {!file ? (
        <p className="dialog__body">{t("trial.none")}</p>
      ) : (
        <div className="block" style={{ gap: "var(--space-16)" }}>
          <div className="row row--wrap trial-controls">
            <Field label={t("trial.file")}>
              <select className="select" aria-label={t("trial.file")} value={file.path} onChange={(e) => setPath(e.target.value)}>
                {staged.map((s) => (
                  <option key={s.path} value={s.path}>
                    {middleTruncate(fileName(s.path), 40)}
                  </option>
                ))}
              </select>
            </Field>
            <div className="grow">
              <Field label={t("trial.mode")}>
                <Segmented<TrialMode> label={t("trial.mode")} value={mode} onChange={setMode} options={[
                  { value: "single", label: t("trial.single") },
                  { value: "multi", label: t("trial.multi") },
                  { value: "recommend", label: t("trial.recommend") },
                ]} />
              </Field>
            </div>
          </div>
          <div className="row row--wrap trial-controls">
            {mode === "single" && maxStart > 0 ? (
              <div className="grow">
                <Field label={`${t("trial.start")} ${clock(from)}`}>
                  <Slider label={t("trial.start")} min={0} max={maxStart} value={from} onChange={setStart} />
                </Field>
              </div>
            ) : (
              <div className="grow small muted trial-hint">
                {t(total > 0 && total <= Number(duration) ? "trial.short" : mode === "recommend" ? "trial.recommendHint" : mode === "multi" ? "trial.multiHint" : "trial.fromStart")}
              </div>
            )}
            <Field label={t(mode === "recommend" ? "trial.perPreset" : "trial.duration")}>
              <Segmented
                label={t(mode === "recommend" ? "trial.perPreset" : "trial.duration")}
                value={duration}
                onChange={setDuration}
                options={[
                  { value: "5", label: t("time.seconds", { n: 5 }) },
                  { value: "10", label: t("time.seconds", { n: 10 }) },
                  { value: "20", label: t("time.seconds", { n: 20 }) },
                ]}
              />
            </Field>
            {running ? (
              <Button onClick={() => { cancelTrial(); setRunning(false); }}>{t("trial.cancel")}</Button>
            ) : (
              <Button className="trial-run" variant={rec ? "default" : "primary"} onClick={run}
                disabled={v?.mode === "copy" || (mode === "recommend" && !comparable)}>
                {t("trial.run")}
              </Button>
            )}
          </div>

          {v?.mode === "copy" ? <div className="issue">{t("issue.trialCopyMode")}</div>
            : mode === "recommend" && !comparable && <div className="issue">{t("issue.trialNotComparable")}</div>}
          {running && (
            <div className="row" role="status">
              <Spinner /> <span className="muted">{progress && progress.total > 1 ? t("trial.progress", progress) : t("trial.running")}</span>
            </div>
          )}
          {error && <div className="issue issue--bad" role="alert">{error}</div>}

          {result && (
            <>
              {est != null && size > 0 && !settings?.trim && (est > size || (min != null && est * 100 > size * (100 - min))) && (
                <div className="issue" role="status">
                  {est > size ? t("trial.larger", { size: bytes(size) }) : t("trial.belowMin", { min: min! })}
                </div>
              )}
              {rec && <Suggestions rec={rec} single={!!file.pick} apply={() => {
                if (file.pick) {
                  const c = rec.candidates.find(c => c.level === rec.level)!;
                  useStore.getState().setPicks(new Map([[file.info!, { ...file.pick, level: c.level, quality: c.quality, bytes: c.estFullBytes }]]));
                } else useStore.getState().updateSettings(s => {
                  s.video.level = rec.level;
                  s.video.rate = { kind: "level" };
                });
                onClose();
              }} />}
              <div className="metric-grid" aria-live="polite">
                <div className="metric">
                  <div className="metric__v">{bytes(result.bytes)}</div>
                  <div className="metric__l">
                    {t("trial.size")} ({t("time.seconds", { n: result.segmentSecs.toFixed(0) })}
                    {result.sourceSegmentBytes ? t("trial.sourceSize", { size: bytes(result.sourceSegmentBytes) }) : ""})
                  </div>
                </div>
                {!rec && result.estFullBytes !== null && (
                  <div className="metric">
                    <div className="metric__v">≈ {bytes(result.estFullBytes)}</div>
                    <div className="metric__l">{t("trial.fullSize")}</div>
                  </div>
                )}
                {!rec && result.estEncodeSecs != null && (
                  <div className="metric">
                    <div className="metric__v">≈ {humanDuration(result.estEncodeSecs)}</div>
                    <div className="metric__l">{t("trial.fullTime")}</div>
                  </div>
                )}
                {result.speed !== null && (
                  <div className="metric">
                    <div className="metric__v">{result.speed.toFixed(2)}×</div>
                    <div className="metric__l">
                      {t("trial.speed")}{t("trial.elapsed", { n: result.encodeSecs.toFixed(1) })}
                    </div>
                  </div>
                )}
                {hasScores && (
                  <div className="row row--wrap trial-scores small">
                    <span className="muted">{t("trial.metrics")}</span>
                    {result.vmaf != null && <span>VMAF <strong>{result.vmaf.toFixed(1)}</strong></span>}
                    {result.ssim != null && <span>SSIM <strong>{result.ssim.toFixed(4)}</strong></span>}
                    {result.psnr != null && <span>PSNR <strong>{result.psnr.toFixed(2)} dB</strong></span>}
                  </div>
                )}
              </div>
              <p className="small muted" style={{ margin: 0 }}>
                {t(result.sizeFromBitrate ? "trial.budgetHint" : "trial.estimateHint")} {result.warnings.some((w) => w.code === "rifeActive") ? t("rife.trial") : result.summary.lossless ? t("trial.losslessHint") : hasScores ? t("trial.metricsHint") : t("trial.unscored")}
              </p>
              {result.samples?.length > 1 && (
                <Field label={t("trial.parts")}>
                  <Segmented label={t("trial.parts")} value={String(part)} onChange={next => {
                    if (Number(next) === part) return;
                    setPart(Number(next));
                    setAt(result.samples[Number(next)].duration / 2);
                  }} options={result.samples.map((s, index) => ({ value: String(index), label: clock(s.start) }))} />
                </Field>
              )}
              <Field label={t("trial.compareAt", { compare: t("trial.compare"), time: clock(at) })}>
                <Slider label={t("trial.compare")} min={0} max={Math.max(0.1, seconds - 0.1)} step={0.1} value={at} onChange={setAt} />
              </Field>
              {frames === "error" ? <div className="issue" role="status">{t("trial.previewError")}</div>
                : <Compare before={frames?.before ?? null} after={frames?.after ?? null} />}
              {hdr && <p className="small muted">{t("trial.hdrNote")}</p>}
            </>
          )}
        </div>
      )}
      <div className="dialog__actions" style={{ marginTop: "var(--space-16)" }}>
        <Button onClick={onClose}>
          {t("common.close")}
        </Button>
      </div>
    </Dialog>
  );
}
