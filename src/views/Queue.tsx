import { memo, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { ChevronDown, FileText, FolderSearch, Headphones, MoreHorizontal, Play, RotateCcw, Square, X } from "lucide-react";
import { flushSync } from "react-dom";
import { Filters, HistoryButton, matches, noFilter } from "./History";
import { AudioCompare } from "./AudioCompare";
import { batchStats, comparable, isAudioJob } from "../lib/batch";
import { audioFormats } from "../lib/audio";
import { qualityText } from "../lib/video";
import { api } from "../lib/api";
import { bytes, clock, codecLabel, fileName, humanDuration, middleTruncate, percent, ratioLabel } from "../lib/format";
import { checkName, checkValue, notice, t, useLocale } from "../lib/i18n";
import { useShallow } from "zustand/react/shallow";
import { queueCounts, selectOrdered, useStore } from "../lib/store";
import { type Job, isActive } from "../lib/types";
import { Button, Chip, HoldButton, IconButton, Menu } from "../components/ui";

const dotClass = (j: Job) =>
  ({
    probing: "dot dot--run",
    encoding: "dot dot--run",
    muxing: "dot dot--run",
    verifying: "dot dot--run",
    done: "dot dot--ok",
    skipped: "dot dot--muted",
    failed: "dot dot--bad",
    needsInput: "dot dot--ask",
    cancelled: "dot dot--muted",
    waiting: "dot",
  })[j.state];

function targetChips(j: Job) {
  const p = j.plan;
  const spec = j.spec;
  if (spec.kind === "audio") return [
    <Chip key="codec" tone="accent">{audioFormats[spec.codec].label}</Chip>,
    audioFormats[spec.codec].lossless
      ? <Chip key="mode" tone="ok">{t("common.lossless")}</Chip>
      : <Chip key="rate">{spec.bitrateKbps} kbps</Chip>,
    spec.codec === "flac" && spec.flacLevel != null &&
      <Chip key="level">{t("ac.flacLevel", { n: spec.flacLevel })}</Chip>,
  ];
  if (spec.kind === "extract") return [<Chip key="k">{t("job.extractTrack", { n: spec.streamIndex })}</Chip>];
  if (spec.kind === "mux") return [<Chip key="k">{t("mux.tabMux")}</Chip>, <Chip key="c">{spec.output.container.toUpperCase()}</Chip>];
  const s = spec.settings;
  const chips = [];
  const from = j.source?.video ? codecLabel(j.source.video) : null;
  const to = s.video.mode === "copy" ? (from ?? t("job.originalCodec")) : codecLabel(s.video.codec);
  chips.push(
    <Chip key="codec" tone="accent">
      {from ? `${from} → ${to}` : to}
    </Chip>,
  );
  chips.push(<Chip key="ctr">{s.output.container.toUpperCase()}</Chip>);
  if (s.video.mode === "lossless") chips.push(<Chip key="m" tone="ok">{t("common.lossless")}</Chip>);
  else if (s.video.mode === "copy") chips.push(<Chip key="m">{t("common.streamCopy")}</Chip>);
  else if (p?.quality) chips.push(<Chip key="q">{qualityText(p.quality, p.encoder)}</Chip>);
  if (s.video.transforms.rife) chips.push(<Chip key="rife" tone="accent">RIFE {s.video.transforms.rifeFps ?? "60"} fps</Chip>);
  if (s.trim) chips.push(<Chip key="t">{t("job.trimRange", { start: clock(s.trim.start), end: s.trim.end !== null ? clock(s.trim.end) : t("job.end") })}</Chip>);
  if (p?.hw) chips.push(<Chip key="hw">GPU</Chip>);
  if (s.audio.mode === "none") chips.push(<Chip key="a">{t("job.noAudio")}</Chip>);
  else if (s.audio.mode === "transcode") chips.push(<Chip key="a">{t("job.audioCodec", { codec: s.audio.codec.toUpperCase() })}</Chip>);
  return chips;
}

const JobRow = memo(function JobRow({ job, index, total, filtered }: { job: Job; index: number; total: number; filtered: boolean }) {
  useLocale();
  const [open, setOpen] = useState(false);
  const [listen, setListen] = useState(false);
  const rife = job.stats.rife;
  const [log, setLog] = useState<string | null>(null);
  useEffect(() => setLog(null), [job.attempts]);
  const active = isActive(job.state);
  const canMove = !filtered && job.state === "waiting";
  const run = async (fn: () => Promise<unknown>) => {
    try {
      await fn();
    } catch (e) {
      toast.error(String(e));
    }
  };
  // The scheduler indexes the full queue, while the menu moves between visible rows.
  const move = (target: number) => run(async () => {
    const state = useStore.getState();
    const audio = isAudioJob(job);
    const neighbor = selectOrdered(state).filter(j => isAudioJob(j) === audio)[target];
    if (neighbor) await api.move(job.id, state.order.indexOf(neighbor.id));
  });
  const showLog = () => run(async () => setLog(await api.readLog(job.id)));
  const dur = job.source?.duration ?? null;
  const fillTone = job.state === "verifying" ? "timeline__fill timeline__fill--verify" : job.state === "done" ? "timeline__fill timeline__fill--done" : "timeline__fill";
  const showTimeline = active || (job.state === "waiting" && job.progress > 0);
  const out = job.output ?? job.plannedOutput;

  return (
    <div className="item" data-state={job.state} tabIndex={-1} role="group" aria-label={job.name + " · " + t(`state.${job.state}`)}>
      <div className="item__main">
        <span className={dotClass(job)} aria-hidden />
        <div style={{ minWidth: 0 }}>
          <div className="item__name" title={job.spec.kind === "convert" ? job.spec.input : job.name}>
            {middleTruncate(job.name, 64)}
          </div>
          <div className="item__sub">
            <span className={job.state === "failed" ? "bad-text" : ""}>{t(`state.${job.state}`)}</span>
            {job.interrupted && job.state === "waiting" && <Chip tone="ask">{t("job.interrupted")}</Chip>}
            <span className="chips">{targetChips(job)}</span>
          </div>
        </div>
        <div className="item__actions">
          {job.state === "done" && out && (
            <>
              <Chip tone="ok">✓ {t("job.verified")}</Chip>
              {isAudioJob(job) && job.verify?.ok && (
                <IconButton label={t("listen.title")} onClick={e => { e.currentTarget.focus(); setListen(true); }}>
                  <Headphones size={15} />
                </IconButton>
              )}
              <IconButton label={t("job.open")} onClick={() => run(() => api.openPath(out))}>
                <Play size={15} />
              </IconButton>
              <IconButton label={t("job.reveal")} onClick={() => run(() => api.reveal(out))}>
                <FolderSearch size={15} />
              </IconButton>
            </>
          )}
          {(active || job.state === "waiting" || job.state === "needsInput") && (
            <IconButton label={t("job.cancel")} onClick={() => run(() => api.cancel(job.id))}>
              <Square size={13} />
            </IconButton>
          )}
          {(job.state === "failed" || job.state === "cancelled") && (
            <IconButton label={t("job.retry")} onClick={() => run(() => api.retry(job.id))}>
              <RotateCcw size={15} />
            </IconButton>
          )}
          <IconButton label={t("job.details")} aria-expanded={open} onClick={() => setOpen((o) => !o)}>
            <ChevronDown size={15} style={{ transform: open ? "rotate(180deg)" : undefined, transition: "transform var(--d-fast) var(--ease-out)" }} />
          </IconButton>
          <Menu
            align="right"
            trigger={({ toggle }) => (
              <button type="button" className="icon-btn" aria-label={t("common.more")} onClick={toggle}>
                <MoreHorizontal size={16} />
              </button>
            )}
            items={[
              { label: t("job.moveTop"), onSelect: () => move(0), disabled: !canMove || index === 0 },
              { label: t("job.moveUp"), onSelect: () => move(index - 1), disabled: !canMove || index === 0 },
              { label: t("job.moveDown"), onSelect: () => move(index + 1), disabled: !canMove || index === total - 1 },
              { label: t("job.moveBottom"), onSelect: () => move(total - 1), disabled: !canMove || index === total - 1 },
              { separator: true, label: "" },
              { label: t("job.log"), onSelect: () => {
                  setOpen(true);
                  showLog();
                }, disabled: !job.logPath },
              { label: t("job.remove"), onSelect: () => run(() => api.remove([job.id])) },
            ]}
          />
        </div>
      </div>

      {listen && <AudioCompare job={job} close={() => setListen(false)} />}
      {showTimeline && (
        <>
          <div className="timeline" aria-hidden>
            <div className="timeline__track">
              <div className={fillTone} style={{ transform: `scaleX(${job.progress})` }} />
            </div>
            <div className="timeline__ticks" />
            <div className="timeline__playhead" style={{ transform: `translateX(${job.progress * 100}%)` }}>
              <div className="timeline__head" />
            </div>
          </div>
          <div className="stats" role="status">
            <span>
              <strong>{percent(job.progress)}</strong>
            </span>
            {job.state === "encoding" && job.stats.outTime !== null && dur !== null && (
              <span>
                {clock(job.stats.outTime)} / {clock(dur)}
              </span>
            )}
            {job.stats.pass && <span>{t("job.pass", { p: job.stats.pass })}</span>}
            {job.stats.speed !== null && job.state === "encoding" && <span>{t("job.speed", { x: job.stats.speed.toFixed(2) })}</span>}
            {rife && job.state === "encoding" && <span>{t("rife.live", { fps: rife.fps.toFixed(1), device: rife.gpu ? "GPU" : "CPU", depth: rife.depth })}</span>}
            {!rife && !isAudioJob(job) && job.stats.fps !== null && job.state === "encoding" && <span>{Math.round(job.stats.fps)} fps</span>}
            {job.stats.etaSecs !== null && <span>{t("job.eta", { t: humanDuration(job.stats.etaSecs) })}</span>}
            {job.state === "verifying" && <span>{t("job.verifying")}</span>}
          </div>
        </>
      )}

      {(job.state === "done" || job.state === "skipped") && (
        <div className="stats">
          {job.outputSize !== null && (
            <span>
              <strong>{bytes(job.outputSize)}</strong>
            </span>
          )}
          {job.outputSize !== null && job.source?.size && comparable(job) ? (
            (() => {
              const r = ratioLabel(job.outputSize, job.source.size);
              return <span className={r.smaller ? "ok-text" : ""}>{r.smaller ? t("job.saved", { p: r.text }) : t("job.grew", { p: r.text })}</span>;
            })()
          ) : null}
          <span>{t("job.elapsed", { t: humanDuration(job.elapsedMs / 1000) })}</span>
          {rife && <span>{t("rife.mean", { fps: rife.fps.toFixed(1), n: rife.inferred })}</span>}
          {out && (
            <span className="muted" title={out}>
              {middleTruncate(fileName(out), 40)}
            </span>
          )}
        </div>
      )}

      {job.state === "needsInput" && job.issues.length > 0 && (
        <div className="item__issues">
          {job.issues.map((iss, i) => (
            <div className="issue" key={i}>
              <span>{notice("issue", iss)}</span>
              {iss.fixes.length > 0 && (
                <div className="issue__fixes">
                  {iss.fixes.map((f) => (
                    <Button key={f.id} size="sm" onClick={() => run(() => api.resolve(job.id, f.id))}>
                      {t(`fix.${f.id}`)}
                    </Button>
                  ))}
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      {job.state === "failed" && job.error && (
        <div className="item__issues">
          <div className="issue issue--bad">
            <span>{notice("err", job.error)}</span>
            <div className="issue__fixes">
              <Button size="sm" onClick={() => run(() => api.retry(job.id))}>
                <RotateCcw size={13} /> {t("job.retry")}
              </Button>
              {job.canRetryCpu && (
                <Button size="sm" onClick={() => run(async () => {
                  if (!(await api.resolve(job.id, "retryCpu"))) toast.error(t("job.cpuUnavailable"));
                })}>{t("job.retryCpu")}</Button>
              )}
              {job.logPath && (
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    setOpen(true);
                    showLog();
                  }}
                >
                  <FileText size={13} /> {t("job.log")}
                </Button>
              )}
            </div>
          </div>
        </div>
      )}

      {job.state === "cancelled" && job.error && <div className="notes">{notice("err", job.error)}</div>}

      {job.gpuFailure && (
        <div className="notes">{t("job.switchedCpu", { encoder: job.gpuFailure.params.encoder, reason: notice("err", job.gpuFailure) })}</div>
      )}
      {job.warnings.length > 0 && (job.state === "done" || job.state === "skipped" || job.state === "waiting" || active) && (
        <div className="notes">
          {job.warnings.map((w, i) => (
            <span key={i}>· {w.code === "savingsNotMet"
              ? t("warn.savingsNotMet", { min: w.params.min, size: bytes(Number(w.params.bytes)) })
              : notice("warn", w)}</span>
          ))}
        </div>
      )}

      {open && (
        <div className="details selectable">
          {job.verify && (
            <>
              <div className="ins__label" style={{ marginBottom: "var(--space-6)" }}>
                {t("job.checks")}
              </div>
              <div className="checks">
                {job.verify.checks.map((c) => (
                  <div key={c.name} style={{ display: "contents" }}>
                    <span className={c.ok ? "checks__ok" : "checks__bad"}>{c.ok ? "✓" : "✗"}</span>
                    <span>{checkName(c.name)}</span>
                    <span className="muted">
                      {c.ok ? checkValue(c.actual) : t("job.checkMismatch", { expected: checkValue(c.expected), actual: checkValue(c.actual) })}
                    </span>
                  </div>
                ))}
              </div>
            </>
          )}
          <dl className="kv" style={{ marginTop: job.verify ? "var(--space-10)" : 0 }}>
            <dt>{t("job.source")}</dt>
            <dd>{job.spec.kind === "convert" ? job.spec.input : job.spec.kind === "mux" ? job.spec.main : job.spec.input}</dd>
            {out && (
              <>
                <dt>{t("job.output")}</dt>
                <dd>{out}</dd>
              </>
            )}
            {job.plan?.encoder && (
              <>
                <dt>{t("adv.encoder")}</dt>
                <dd>
                  {job.plan.encoder}
                  {job.plan.threads ? `, ${t("common.threads", { n: job.plan.threads })}` : ""}
                </dd>
              </>
            )}
            {job.attempts > 1 && (
              <>
                <dt>{t("job.attempt")}</dt>
                <dd>{t("job.attempts", { n: job.attempts })}</dd>
              </>
            )}
          </dl>
          {job.gpuFailure?.detail && <pre className="log">{job.gpuFailure.params.encoder} · {job.gpuFailure.detail}</pre>}
          {job.error?.detail && <pre className="log">{job.error.detail}</pre>}
          {log !== null && <pre className="log">{log || t("job.emptyLog")}</pre>}
          {log === null && job.logPath && (
            <Button size="sm" variant="ghost" onClick={showLog} style={{ marginTop: "var(--space-8)" }}>
              <FileText size={13} /> {t("job.log")}
            </Button>
          )}
        </div>
      )}
    </div>
  );
});

export function QueueSection({ audio }: { audio: boolean }) {
  const jobs = useStore(useShallow(st => selectOrdered(st).filter(j => isAudioJob(j) === audio)));
  const counts = queueCounts(jobs);
  const { running, waiting } = counts;
  const list = useRef<HTMLDivElement>(null);
  const [filter, setFilter] = useState(noFilter);
  const [retrying, setRetrying] = useState(false);
  const filtered = !!(filter.state || filter.text);
  const visible = filtered ? jobs.filter(j => matches(filter, j.state, j.name, j.spec.kind === "mux" ? j.spec.main : j.spec.input,
    j.output ?? j.plannedOutput, j.plan?.encoder, j.plan?.audio, j.plan?.video)) : jobs;
  const cancelled = filter.state === "cancelled";
  const retry = visible.filter(j => j.state === (cancelled ? "cancelled" : "failed")).map(j => j.id);
  async function retryVisible() {
    setRetrying(true);
    try { toast.success(t("filter.retried", { n: await api.retryMany(retry) })); }
    catch (e) { toast.error(String(e)); }
    finally { setRetrying(false); }
  }
  function jump(state: "needsInput" | "failed") {
    if (filtered) flushSync(() => setFilter(noFilter));
    const row = list.current?.querySelector<HTMLElement>(`.item[data-state="${state}"]`);
    row?.focus({ preventScroll: true });
    row?.scrollIntoView({ block: "center" });
  }
  const status = useStore((st) => st.status);
  const { fraction, finished, eta, saved } = batchStats(jobs, !!status?.paused || !!status?.blocked);
  const manifest = useStore((st) => st.manifest);
  const done = visible.filter(j => j.state === "done" || j.state === "skipped").map(j => j.id);
  const clearLabel = t(visible.some(j => j.state === "skipped") ? "queue.clearFinished" : "queue.clearDone");
  const conc = status?.concurrency;
  const concurrency = conc?.kind === "fixed" ? conc.n : t("queue.concurrencyAuto");
  const setConc = (n: number | null) => api.setConcurrency(n === null ? { kind: "auto" } : { kind: "fixed", n }).catch((e) => toast.error(String(e)));

  return (
    <section aria-label={t("queue.title")}>
      <div className="section__head">
        <span className="section__title">{t("queue.title")}</span>
        <span className="section__meta">
          {[
            status?.paused ? t("queue.paused") : "",
            running > 0 ? t("queue.running", { n: running }) : "",
            waiting > 0 ? t("queue.waitingCount", { n: waiting }) : "",
          ].filter(Boolean).join(t("common.listSeparator"))}
        </span>
        <div className="queue-issues" aria-live="polite" aria-atomic="true">
          {(["needsInput", "failed"] as const).map(state => {
            if (!counts[state]) return null;
            const label = t(`queue.${state}`, { n: counts[state] });
            const action = t("queue.jump", { status: label });
            return <Button key={state} size="sm" data-issue={state} title={action} aria-label={action} onClick={() => jump(state)}>{label}</Button>;
          })}
        </div>
        {jobs.length > 0 && (
          <div className="queue-controls">
            <Menu
              align="right"
              trigger={({ toggle }) => (
                <Button size="sm" variant="ghost" onClick={toggle} aria-label={t("queue.concurrency") + ": " + concurrency}>
                  <span className="full-label">{t("queue.concurrency")}: {concurrency}</span>
                  <span className="short-label">{t("queue.parallelShort")}: {concurrency}</span>
                </Button>
              )}
              items={[
                {
                  label: t("queue.autoHint", { cpu: status?.cpuSlots ?? 1, threads: status?.threadsPerJob ?? "—", light: status?.lightSlots ?? 1 }),
                  heading: true,
                },
                { label: t("queue.concurrencyAuto"), checked: conc?.kind === "auto", onSelect: () => setConc(null) },
                ...[1, 2, 3, 4].map((n) => ({ label: t("queue.parallelCount", { n }), checked: conc?.kind === "fixed" && conc.n === n, onSelect: () => setConc(n) })),
              ]}
            />
            <Button size="sm" onClick={() => api.setPaused(!status?.paused).catch((e) => toast.error(String(e)))}>
              {status?.paused ? t("queue.resume") : t("queue.pause")}
            </Button>
            <HoldButton label={clearLabel} disabled={!done.length} onConfirm={() => api.remove(done).catch((e) => toast.error(String(e)))}>
              <span className="full-label">{clearLabel}</span>
              <span className="short-label">{t("queue.holdShort")}</span>
            </HoldButton>
          </div>
        )}
      </div>

      {jobs.length > 0 && (
        <div className="batch-progress">
          <div className="stats">
            <strong>{t("batch.progress", { done: finished, total: jobs.length })} · {percent(fraction)}</strong>
            {eta != null && <span>{t("batch.eta", { t: humanDuration(eta) })}</span>}
            {saved != null && <span className={saved > 0 ? "ok-text" : ""}>
              {t(saved < 0 ? "batch.grew" : "batch.saved", { size: bytes(Math.abs(saved)) })}
            </span>}
          </div>
          <div role="progressbar" aria-label={t("batch.total")} aria-valuenow={Math.floor(fraction * 100)} className="timeline__track">
            <div className="timeline__fill" style={{ transform: `scaleX(${fraction})` }} />
          </div>
        </div>
      )}
      {status && status.recovered > 0 && status.paused && (
        <div className="banner banner--ask" style={{ marginBottom: "var(--space-10)" }}>
          <span className="grow">{t("queue.recovered", { n: status.recovered })}</span>
          <Button size="sm" variant="primary" onClick={() => api.setPaused(false)}>
            {t("queue.resumeRecovered")}
          </Button>
        </div>
      )}
      {status?.blocked === "memory" && (
        <div className="banner banner--ask" style={{ marginBottom: "var(--space-10)" }}>
          {t("queue.blockedMemory")}
        </div>
      )}
      {manifest && manifest.pending > 0 && (
        <div className="banner banner--ask" style={{ marginBottom: "var(--space-10)" }}>
          <span className="grow">{t("queue.manifestPending", { n: manifest.pending })}</span>
          <Button size="sm" onClick={() => api.manifestFlush().then((m) => useStore.setState({ manifest: m }))}>
            {t("queue.manifestRetry")}
          </Button>
        </div>
      )}

      {jobs.length > 0 && (
        <Filters value={filter} change={setFilter}>
          {retry.length > 0 && <Button disabled={retrying} onClick={retryVisible}>
            <RotateCcw size={14} /> {t(cancelled ? "filter.resume" : "filter.retry", { n: retry.length })}
          </Button>}
          <HistoryButton />
        </Filters>
      )}
      {jobs.length === 0 ? (
        <p className="muted small">{t(audio ? "ac.empty" : "queue.empty")}</p>
      ) : !visible.length ? (
        <div className="row row--wrap">
          <span className="muted small" role="status">{t("filter.none")}</span>
          <Button variant="ghost" onClick={() => setFilter(noFilter)}>{t("filter.clear")}</Button>
        </div>
      ) : (
        <div className="list" ref={list}>
          {visible.map((j, i) => (
            <JobRow key={j.id} job={j} index={i} total={jobs.length} filtered={filtered} />
          ))}
        </div>
      )}
    </section>
  );
}

export function StagedRowActions({ path }: { path: string }) {
  const remove = useStore((st) => st.removeStaged);
  return (
    <IconButton label={t("staged.remove")} onClick={() => remove(path)}>
      <X size={15} />
    </IconButton>
  );
}
