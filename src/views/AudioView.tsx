import { useEffect, useEffectEvent } from "react";
import { create } from "zustand";
import { AudioLines, FolderOpen, Gauge, Ruler, ShieldCheck, X } from "lucide-react";
import { toast } from "sonner";
import { Button, Check, Chip, IconButton, modalOpen, Segmented } from "../components/ui";
import { api, pickPaths, VIDEO_EXTENSIONS } from "../lib/api";
import { audioCodec, audioCodecs, audioFormats, audioIssue, audioJob, audioOutput, audioPrefs, rates, singleAudio,
  type AudioRow as Row } from "../lib/audio";
import { bytes, clock, fileName, middleTruncate } from "../lib/format";
import { notice, t } from "../lib/i18n";
import { importFiles, submitBatch, useStore } from "../lib/store";
import { FLAC_LEVELS, type AudioFileCodec, type AudioPrefs, type AudioStream, type FlacLevel, type OutputSettings } from "../lib/types";
import { FlacTrialButton } from "./FlacTrial";
import { FolderOption, SavingsGuard } from "./OutputOptions";
import { MediaWorkspace } from "./MediaWorkspace";

const extensions = ["wav", "flac", "aif", "aiff", "mp3", "m4a", "aac", "opus", "ogg", "oga", "wma", "mka", "alac", "caf", "ac3", "amr", "wv", "ape", "tta", "tak"];
export const isAudioFile = (path: string) => extensions.includes(path.split(".").pop()?.toLowerCase() ?? "");
export const pickAudio = () => pickPaths({ multiple: true, filters: [
  { name: t("ac.media"), extensions: [...extensions, ...VIDEO_EXTENSIONS] },
  { name: t("common.allFiles"), extensions: ["*"] },
] });

const useAudio = create<{rows: Row[]; busy: boolean}>(() => ({ rows: [], busy: false }));
const update = useAudio.setState;

function save(changes: Partial<AudioPrefs>) {
  useStore.getState().setConfig(c => { c.audioExport = { ...(c.audioExport ?? audioPrefs()), ...changes }; });
}

async function load(paths: string[]) {
  const state = useAudio.getState();
  const { config, settings } = useStore.getState();
  if (!paths.length || state.busy || !settings) return;
  update({ busy: true });
  try {
    const dest = audioOutput(settings.output, config?.audioExport ?? audioPrefs());
    const fresh = await importFiles(paths, state.rows.map(row => row.path), true, dest.customDir);
    for (let i = 0; i < fresh.length; i += 4) {
      const batch = fresh.slice(i, i + 4);
      const entries = await api.probeFiles(batch.map(f => f.path));
      update(({ rows }) => ({
        rows: [...rows, ...entries.map((e, j) => ({
          ...e, folder: batch[j].folder, track: e.info?.audio.find(a => a.default) ?? e.info?.audio[0],
        }))],
      }));
    }
  } catch (err) {
    toast.error(String(err));
  } finally {
    update({ busy: false });
  }
}

function trackLabel(a: AudioStream) {
  return [a.codec.toUpperCase(), a.language, a.title, t("info.channelCount", { n: a.channels }),
    a.sampleRate && a.sampleRate + " Hz", a.bitsPerSample && a.bitsPerSample + "-bit",
    a.bitRate && Math.round(a.bitRate / 1000) + " kbps"].filter(Boolean).join(" · ");
}

function durationOf(row: Row) {
  return row.track?.duration ?? row.info?.duration;
}

function AudioRow({ row, prefs, busy, output }: { row: Row; prefs: AudioPrefs; busy: boolean; output: OutputSettings }) {
  const { path, info, error, track } = row;
  const duration = durationOf(row);
  const codec = audioCodec(prefs, track);
  const issue = track && codec !== "keep" && audioIssue(track, codec);
  const keep = singleAudio(row);
  const action = codec !== "keep" ? audioFormats[codec].label : t(keep ? "ac.keep" : "ac.copy");
  return (
    <div className="item audio-file">
      <div className="item__main">
        <span className={`dot dot--${!track ? "bad" : issue ? "ask" : codec === "keep" && keep ? "muted" : "ok"}`} aria-hidden />
        <div className="audio-file__source">
          <div className="item__name" title={path}>{middleTruncate(fileName(path), 64)}</div>
          <div className="item__sub">
            {info && <span>{clock(duration)} · {bytes(info.size)}</span>}
            {track && duration && prefs.mode === "lossy" ? <span>{t("ac.estimate", { size: bytes(duration * prefs.rate * 125) })}</span> : null}
            {!track && <span className="bad-text">{error ? notice("err", { code: error }) : t("media.noAudio")}</span>}
          </div>
          {track && info && info.audio.length > 1 && (
            <select className="select" aria-label={t("audio.tracks")} value={track.index} disabled={busy}
              onChange={e => {
                const next = info.audio.find(a => a.index === Number(e.target.value));
                update(({ rows }) => ({ rows: rows.map(r => r === row ? { ...r, track: next } : r) }));
              }}>
              {info.audio.map(a => (
                <option key={a.index} value={a.index}>#{a.index} · {[a.language, a.codec.toUpperCase(), a.title && middleTruncate(a.title, 12)].filter(Boolean).join(" · ")}</option>
              ))}
            </select>
          )}
          {track && <div className="item__sub">{trackLabel(track)}</div>}
          {track && prefs.mode === "smart" && <div className="item__sub">
            <Chip tone={codec === "keep" ? undefined : "accent"}>{action}</Chip>
            {t("ac.reason." + codec)}
          </div>}
          {output.dir === "custom" && output.preserveFolders && row.folder &&
            <div className="item__sub"><FolderOpen size={13} />{row.folder}</div>}
          {issue && <div className="item__sub bad-text">{t(issue)}</div>}
        </div>
        <div className="item__actions">
          <IconButton disabled={busy} label={t("staged.remove")} onClick={() => update(({ rows }) => ({ rows: rows.filter(r => r !== row) }))}>
            <X size={15} />
          </IconButton>
        </div>
      </div>
    </div>
  );
}

const presets = { high: 256, balanced: 128, small: 64 };

function AudioInspector({ prefs, encoders, output, estimate, issue, counts }: {
  prefs: AudioPrefs; encoders: string[]; output: OutputSettings; estimate: number | null; issue?: string;
  counts: Record<string, number>;
}) {
  const rows = useAudio(s => s.rows);
  const { mode, rate, customRate, lossyCodec, losslessCodec, flacLevel, folder, minSavings } = prefs;
  const smart = mode === "smart";
  const lossless = mode !== "lossy";
  const codec = lossless ? losslessCodec : lossyCodec;
  const flac = smart ? !!counts.flac : codec === "flac";
  const encoding = !smart || flac || !!counts.wavpack;
  const supported = (c: AudioFileCodec) => encoders.includes(audioFormats[c].encoder);
  const choices = (lossless: boolean) => audioCodecs.filter(c => audioFormats[c].lossless === lossless);
  const selectMode = (mode: AudioPrefs["mode"]) => {
    if (mode === "smart") return save({ mode, minSavings: minSavings === undefined ? 0 : minSavings });
    const next = mode === "lossless";
    const preferred = next ? losslessCodec : lossyCodec;
    const available = choices(next).filter(supported);
    const compatible = (c: AudioFileCodec) => !rows.some(r => r.track && audioIssue(r.track, c));
    const chosen = supported(preferred) && compatible(preferred) ? preferred : available.find(compatible) ?? available[0];
    if (chosen) save(next ? { mode, losslessCodec: chosen } : { mode, lossyCodec: chosen });
  };
  const choose = async () => {
    const [dir] = await pickPaths({ directory: true, multiple: false });
    if (dir) save({ folder: dir });
  };
  const where = output.customDir || (output.subfolder ? t("out.besideLocation", { name: output.subfolder }) : t("ac.beside"));
  const presetRates = { ...presets, custom: customRate };
  const preset = (Object.keys(presetRates) as (keyof typeof presetRates)[]).find(key => presetRates[key] === rate) ?? "custom";
  const summary = Object.entries(counts).map(([key, n]) => {
    const name = key === "flac" || key === "wavpack" ? audioFormats[key].label : t("ac." + key);
    return t("ac.count", { name, n });
  }).join(t("common.listSeparator"));
  return (
    <aside className="inspector audio-output" aria-label={t("ac.title")}>
      <div className="ins__body">
        <div className="ins__group">
          <h2 className="ins__label">{t("ins.mode")}</h2>
          <Segmented label={t("ins.mode")} value={mode} onChange={selectMode}
            options={[
              { value: "smart", label: t("ac.smart") },
              { value: "lossy", label: t("mode.lossy"), disabled: !choices(false).some(supported) },
              { value: "lossless", label: t("ac.lossless"), disabled: !choices(true).some(supported) },
            ]} />
          <p className="ins__explain">{t(smart ? "ac.smartHint" : lossless ? "ac.losslessHint" : "ac.lossyHint")}</p>
          {issue && <p className="small bad-text" role="alert">{issue}</p>}
        </div>
        {!smart && <div className="ins__group">
          <div className="ins__label">{t("ins.codec")}</div>
          <Segmented<AudioFileCodec> label={t("ins.codec")} value={codec}
            options={choices(lossless).map(value => ({ value, label: audioFormats[value].label, disabled: !supported(value) }))}
            onChange={value => save(lossless ? { losslessCodec: value } : { lossyCodec: value })} />
          <p className="ins__explain">{t("ac.codec." + codec)}</p>
        </div>}
        {flac && (
          <div className="ins__group">
            <div className="ins__label">{t("ac.flacLevels")}</div>
            <Segmented<FlacLevel> label={t("ac.flacLevels")} value={flacLevel} onChange={flacLevel => save({ flacLevel })}
              options={FLAC_LEVELS.map(value => ({ value, label: t("ac.flac." + value) + " · " + value }))} />
            <p className="ins__explain">{t("ac.flacHint")}</p>
          </div>
        )}
        {!lossless && (
          <div className="ins__group">
            <div className="ins__label">{t("ac.quality")}</div>
            <Segmented label={t("ac.quality")} value={preset} onChange={key => save({ rate: presetRates[key] })}
              options={[
                { value: "high", label: t("ac.high") }, { value: "balanced", label: t("q.balanced") },
                { value: "small", label: t("q.small") }, { value: "custom", label: t("q.custom") },
              ]} />
            <div className="ins__readout">
              <span className="muted">{t("audio.bitrate")}</span>
              <select className="select" aria-label={t("audio.bitrate")} value={rate} onChange={e => {
                const value = Number(e.target.value);
                save({ rate: value, customRate: Object.values(presets).includes(value) ? customRate : value });
              }}>
                {rates.map(n => <option key={n} value={n}>{n} kbps</option>)}
              </select>
            </div>
            {rows.some(r => (r.track?.channels ?? 0) > 2) && <p className="ins__explain">{t("ac.stereo")}</p>}
            {rows.some(r => r.track?.bitRate && r.track.bitRate <= rate * 1000) && <p className="ins__explain">{t("ac.larger")}</p>}
          </div>
        )}
        <div className="ins__group">
          <div className="ins__label">{t("ins.output")}</div>
          <div className="row">
            <select className="select grow" aria-label={t("out.location")} title={where} value={output.dir}
              onChange={e => e.target.value === "custom" ? void choose() : save({ folder: null })}>
              <option value="besideSource">{t("ac.beside")}</option>
              <option value="custom">{t("out.custom")}</option>
            </select>
            <IconButton label={t("out.choose")} onClick={choose}><FolderOpen size={16} /></IconButton>
          </div>
          {folder !== undefined && <div><Button size="sm" variant="ghost" onClick={() => save({ folder: undefined })}>{t("ac.reset")}</Button></div>}
          {output.dir === "custom" && <FolderOption value={output.preserveFolders} onChange={preserveFolders => save({ preserveFolders })} />}
          <SavingsGuard value={minSavings} onChange={minSavings => save({ minSavings })} audio />
          {encoding && <Check checked={output.keepMetadata} onChange={keepMetadata => save({ keepMetadata })}>{t("ac.metadata")}</Check>}
          <p className="ins__explain">{t("ac.hint")}</p>
        </div>
      </div>
      <div className="summary" aria-live="polite">
        <div className="ins__label">{t("ins.summary")}</div>
        <div className="summary__line"><ShieldCheck size={14} className="ok-text" /><span>{t("sum.keepSource")}</span></div>
        <div className="summary__line"><AudioLines size={14} /><span>
          <strong>{smart ? summary || t("ac.smart") : audioFormats[codec].label}</strong>
          {!smart && " · " + (lossless ? t("ac.lossless") : rate + " kbps")}
          {flac && " · " + t("ac.flacLevel", { n: flacLevel })}
        </span></div>
        {lossless && encoding && <div className="summary__line"><Gauge size={14} /><span>{t("ac.verify")}</span></div>}
        {minSavings != null && <div className="summary__line"><Ruler size={14} /><span>{t("ac.minimum", { min: minSavings })}</span></div>}
        {!smart && <div className="summary__line"><Ruler size={14} /><span>{estimate ? t("sum.sizeEstimate", { size: bytes(estimate) }) : t("sum.sizeUnknown")}</span></div>}
        <div className="summary__line"><FolderOpen size={14} /><span>{t("sum.where", { where })}</span></div>
      </div>
    </aside>
  );
}

export function AudioView() {
  const { rows, busy } = useAudio();
  const prefs = useStore(s => s.config?.audioExport) ?? audioPrefs();
  const encoders = useStore(s => s.caps?.audioEncoders) ?? [];
  const defaults = useStore(s => s.settings?.output);
  const paused = useStore(s => s.status?.paused);
  const onKey = useEffectEvent((e: KeyboardEvent) => {
    if (defaults && (e.metaKey || e.ctrlKey) && e.key === "Enter" && !e.repeat && !e.defaultPrevented && !modalOpen()) {
      e.preventDefault();
      void start();
    }
  });
  useEffect(() => {
    const paths = useStore.getState().pendingAudio;
    useStore.setState({ dropHandler: load, pendingAudio: [] });
    void load(paths);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      useStore.setState({ dropHandler: null });
    };
  }, []);
  if (!defaults) return null;
  const output = audioOutput(defaults, prefs);
  const ready = rows.filter(r => r.track);
  const counts: Record<string, number> = {};
  let issue: string | undefined;
  const check = (codec: AudioFileCodec) => {
    if (!encoders.includes(audioFormats[codec].encoder)) issue ??= t("issue.audioEncoderUnavailable", { codec: audioFormats[codec].label });
  };
  if (prefs.mode !== "smart") check(prefs.mode === "lossy" ? prefs.lossyCodec : prefs.losslessCodec);
  for (const row of ready) {
    const codec = audioCodec(prefs, row.track);
    if (prefs.mode === "smart") {
      const key = codec === "keep" && !singleAudio(row) ? "copy" : codec;
      counts[key] = (counts[key] ?? 0) + 1;
    }
    if (codec === "keep") continue;
    check(codec);
    const problem = audioIssue(row.track!, codec);
    if (problem) issue ??= t(problem);
  }
  const estimate = prefs.mode === "lossy" && ready.length && ready.every(durationOf)
    ? ready.reduce((total, row) => total + durationOf(row)! * prefs.rate * 125, 0) : null;
  const n = ready.length - (counts.keep ?? 0);
  const canStart = !busy && n > 0 && !issue;
  async function start() {
    if (!canStart || useAudio.getState().busy) return;
    const specs = ready.map(row => audioJob(row, prefs, output)).filter(job => job !== null);
    update({ busy: true });
    try {
      const ids = await submitBatch(specs);
      const skipped = new Set(specs.filter((_, i) => ids[i] == null).map(s => s.input));
      update({ rows: rows.filter(r => !r.track || skipped.has(r.path)) });
    } catch (err) {
      toast.error(String(err));
    } finally {
      update({ busy: false });
    }
  }
  return (
    <MediaWorkspace kind="audio" count={rows.length} busy={busy} pickFiles={pickAudio} addPaths={load}
      toolbar={encoders.includes("flac") && <FlacTrialButton rows={ready} busy={busy} prefs={prefs} save={save} />}
      inspector={<AudioInspector prefs={prefs} encoders={encoders} output={output} estimate={estimate} issue={issue} counts={counts} />}>
      {rows.length > 0 && (
        <section aria-label={t("staged.title")}>
          <div className="section__head">
            <span className="section__title">{t("staged.title")}</span>
            <span className="section__meta">{t("staged.fileCount", { n: rows.length })}</span>
            <span className="grow" />
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => update({ rows: [] })}>{t("staged.clear")}</Button>
          </div>
          <div className="list">
            {rows.map(row => <AudioRow key={row.path} row={row} prefs={prefs} output={output} busy={busy} />)}
          </div>
          <div className="start-bar">
            <Button variant="primary" size="lg" disabled={!canStart} onClick={start}>{t(paused ? "staged.queue" : "ac.run", { n })}</Button>
            <span className="small muted grow">{issue ?? (counts.keep ? t("ac.kept", { n: counts.keep }) : t(paused ? "staged.pausedHint" : "staged.startHint"))}</span>
          </div>
        </section>
      )}
    </MediaWorkspace>
  );
}
