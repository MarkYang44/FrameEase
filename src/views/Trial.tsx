import { type CSSProperties, type PointerEvent, useEffect, useLayoutEffect, useRef, useState } from "react";
import { api, fileSrc } from "../lib/api";
import { bytes, clock, fileName, middleTruncate } from "../lib/format";
import { notice, t } from "../lib/i18n";
import { useStore } from "../lib/store";
import type { TrialResult } from "../lib/types";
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

export function TrialDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const allStaged = useStore((st) => st.staged);
  const settings = useStore((st) => st.settings);
  const staged = allStaged.filter((s) => s.info);
  const [path, setPath] = useState<string | null>(null);
  const [start, setStart] = useState(0);
  const [duration, setDuration] = useState("10");
  const [running, setRunning] = useState(false);
  const active = useRef<symbol | null>(null);
  const [result, setResult] = useState<TrialResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [at, setAt] = useState(0);
  const [frames, setFrames] = useState<{ before: string | null; after: string | null }>({ before: null, after: null });

  const file = staged.find((s) => s.path === path) ?? staged[0];
  const total = file?.info?.duration ?? 0;
  const hdr = file?.info?.video.some((v) => v.hdr !== "sdr");

  const source = file?.path;
  useLayoutEffect(() => {
    if (!open || !source) return;
    setPath(source);
    setStart(Math.floor(total * 0.3));
  }, [open, source, total]);

  function cancelTrial() {
    if (!active.current) return;
    active.current = null;
    void api.trialCancel().catch(() => {});
  }

  // Invalidate before paint. A cancelled IPC request can still resolve after
  // another file, segment or new dialog session has taken its place.
  useLayoutEffect(() => {
    setRunning(false);
    setResult(null);
    setFrames({ before: null, after: null });
    setError(null);
    setAt(0);
    return cancelTrial;
  }, [open, source, start, duration, settings]);

  useEffect(() => {
    if (!open || !result || !source) return;
    let alive = true;
    const timer = setTimeout(async () => {
      try {
        const [before, after] = await Promise.all([
          api.extractFrame(source, result.start + at, 1280, "src"),
          api.extractFrame(result.output, at, 1280, "trial"),
        ]);
        if (alive) setFrames({ before, after });
      } catch {
        /* preview frames are best effort */
      }
    }, 120);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [open, result, at, source]);

  const run = async () => {
    if (!file || !settings || active.current) return;
    const request = Symbol();
    active.current = request;
    setRunning(true);
    setError(null);
    setResult(null);
    setFrames({ before: null, after: null });
    try {
      const r = await api.trialRun({ path: file.path, settings, start, duration: Number(duration), metrics: true });
      if (active.current !== request) return;
      setResult(r);
      setAt(r.segmentSecs / 2);
    } catch (e) {
      if (active.current !== request) return;
      const code = String(e);
      if (code !== "cancelled") setError(notice("issue", { code }));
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
            <div className="grow" style={{ minWidth: "min(100%, var(--field-short))" }}>
              <Field label={`${t("trial.start")} ${clock(start)}`}>
                <Slider label={t("trial.start")} min={0} max={Math.max(0, Math.floor(total - 1))} value={start} onChange={setStart} />
              </Field>
            </div>
            <Field label={t("trial.duration")}>
              <Segmented
                label={t("trial.duration")}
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
              <Button variant="primary" onClick={run}>
                {t("trial.run")}
              </Button>
            )}
          </div>

          {running && (
            <div className="row">
              <Spinner /> <span className="muted">{t("trial.running")}</span>
            </div>
          )}
          {error && <div className="issue issue--bad">{error}</div>}

          {result && (
            <>
              <div className="metric-grid">
                <div className="metric">
                  <div className="metric__v">{bytes(result.bytes)}</div>
                  <div className="metric__l">
                    {t("trial.size")} ({t("time.seconds", { n: result.segmentSecs.toFixed(0) })}
                    {result.sourceSegmentBytes ? t("trial.sourceSize", { size: bytes(result.sourceSegmentBytes) }) : ""})
                  </div>
                </div>
                {result.estFullBytes !== null && (
                  <div className="metric">
                    <div className="metric__v">≈ {bytes(result.estFullBytes)}</div>
                    <div className="metric__l">{t("trial.estimate")}{t("trial.estimated")}</div>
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
                {result.vmaf !== null && (
                  <div className="metric">
                    <div className="metric__v">{result.vmaf.toFixed(1)}</div>
                    <div className="metric__l">VMAF</div>
                  </div>
                )}
                {result.ssim !== null && (
                  <div className="metric">
                    <div className="metric__v">{result.ssim.toFixed(4)}</div>
                    <div className="metric__l">SSIM</div>
                  </div>
                )}
                {result.psnr !== null && (
                  <div className="metric">
                    <div className="metric__v">{result.psnr.toFixed(2)} dB</div>
                    <div className="metric__l">PSNR</div>
                  </div>
                )}
              </div>
              <p className="small muted" style={{ margin: 0 }}>
                {t("trial.estimateHint")} {result.warnings.some((w) => w.code === "rifeActive") ? t("rife.trial") : result.summary.lossless ? t("trial.losslessHint") : t("trial.metricsHint")}
              </p>
              <Field label={t("trial.compareAt", { compare: t("trial.compare"), time: clock(at) })}>
                <Slider label={t("trial.compare")} min={0} max={Math.max(0.1, result.segmentSecs - 0.1)} step={0.1} value={at} onChange={setAt} />
              </Field>
              <Compare before={frames.before} after={frames.after} />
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
