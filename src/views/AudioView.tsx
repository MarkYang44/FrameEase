import { useEffect, useEffectEvent } from "react";
import { create } from "zustand";
import { AudioLines, FolderOpen, Gauge, Ruler, ShieldCheck, X } from "lucide-react";
import { toast } from "sonner";
import { Button, Check, IconButton, modalOpen, Segmented } from "../components/ui";
import { api, pickPaths, VIDEO_EXTENSIONS } from "../lib/api";
import { audioCodecs, audioFormats, audioIssue } from "../lib/audio";
import { bytes, clock, fileName, middleTruncate } from "../lib/format";
import { notice, t } from "../lib/i18n";
import { useStore } from "../lib/store";
import { FLAC_LEVELS, type AudioFileCodec, type AudioStream, type FlacLevel, type JobSpec, type OutputSettings, type ProbeEntry } from "../lib/types";
import { MediaWorkspace } from "./MediaWorkspace";

const extensions = ["wav", "flac", "aif", "aiff", "mp3", "m4a", "aac", "opus", "ogg", "oga", "wma", "mka", "alac", "caf", "ac3", "amr", "wv"];
export const isAudioFile = (path: string) => extensions.includes(path.split(".").pop()?.toLowerCase() ?? "");
export const pickAudio = () => pickPaths({ multiple: true, filters: [
  { name: t("ac.media"), extensions: [...extensions, ...VIDEO_EXTENSIONS] },
  { name: t("common.allFiles"), extensions: ["*"] },
] });

type Row = ProbeEntry & { track?: AudioStream };
type AudioState = {
  rows: Row[];
  lossless: boolean;
  lossyCodec: AudioFileCodec;
  losslessCodec: AudioFileCodec;
  flacLevel: FlacLevel;
  rate: number;
  customRate: number;
  folder?: string | null;
  keepMetadata?: boolean;
  busy: boolean;
};
const useAudio = create<AudioState>(() => ({
  rows: [], lossless: false, lossyCodec: "aac", losslessCodec: "flac", flacLevel: 8, rate: 128, customRate: 192, busy: false,
}));
const update = useAudio.setState;

function destination(output: OutputSettings, folder?: string | null) {
  return folder === undefined ? (output.dir === "custom" ? output.customDir : null) : folder;
}

async function load(paths: string[]) {
  const state = useAudio.getState();
  const { config, settings } = useStore.getState();
  if (!paths.length || state.busy || !settings) return;
  update({ busy: true });
  try {
    const scan = await api.scanInputs(paths, !!config?.recursiveScan, true, destination(settings.output, state.folder));
    const have = new Set(state.rows.map(row => row.path));
    const fresh = [...new Set(scan.files)].filter(path => !have.has(path));
    if (scan.errors.length) toast.error(scan.errors[0]);
    if (!fresh.length && !scan.errors.length) toast(t("ac.nothing"));
    for (let i = 0; i < fresh.length; i += 4) {
      const entries = await api.probeFiles(fresh.slice(i, i + 4));
      update(({ rows }) => ({
        rows: [...rows, ...entries.map(e => ({
          ...e, track: e.info?.audio.find(a => a.default) ?? e.info?.audio[0],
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

function AudioRow({ row, codec, rate, busy }: { row: Row; codec: AudioFileCodec; rate: number; busy: boolean }) {
  const { path, info, error, track } = row;
  const duration = durationOf(row);
  const issue = track && audioIssue(track, codec);
  const lossless = audioFormats[codec].lossless;
  return (
    <div className="item audio-file">
      <div className="item__main">
        <span className={`dot dot--${!track ? "bad" : issue ? "ask" : "ok"}`} aria-hidden />
        <div className="audio-file__source">
          <div className="item__name" title={path}>{middleTruncate(fileName(path), 64)}</div>
          <div className="item__sub">
            {info && <span>{clock(duration)} · {bytes(info.size)}</span>}
            {track && duration && !lossless ? <span>{t("ac.estimate", { size: bytes(duration * rate * 125) })}</span> : null}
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
const rates = [64, 96, 128, 160, 192, 256, 320];

function AudioInspector({ codec, encoders, output, estimate }: {
  codec: AudioFileCodec; encoders: string[]; output: OutputSettings; estimate: number | null;
}) {
  const { rows, lossless, rate, customRate, lossyCodec, losslessCodec, flacLevel, folder } = useAudio();
  const format = audioFormats[codec];
  const supported = (c: AudioFileCodec) => encoders.includes(audioFormats[c].encoder);
  const choices = (mode: boolean) => audioCodecs.filter(c => audioFormats[c].lossless === mode);
  const selectMode = (mode: "lossy" | "lossless") => {
    const next = mode === "lossless";
    const preferred = next ? losslessCodec : lossyCodec;
    const available = choices(next).filter(supported);
    const compatible = (c: AudioFileCodec) => !rows.some(r => r.track && audioIssue(r.track, c));
    const chosen = supported(preferred) && compatible(preferred) ? preferred : available.find(compatible) ?? available[0];
    if (chosen) update(next ? { lossless: true, losslessCodec: chosen } : { lossless: false, lossyCodec: chosen });
  };
  const choose = async () => {
    const [dir] = await pickPaths({ directory: true, multiple: false });
    if (dir) update({ folder: dir });
  };
  const where = output.customDir || (output.subfolder ? t("out.besideLocation", { name: output.subfolder }) : t("ac.beside"));
  const presetRates = { ...presets, custom: customRate };
  const preset = (Object.keys(presetRates) as (keyof typeof presetRates)[]).find(key => presetRates[key] === rate) ?? "custom";
  const issue = rows.map(r => r.track && audioIssue(r.track, codec)).find(Boolean);
  return (
    <aside className="inspector audio-output" aria-label={t("ac.title")}>
      <div className="ins__body">
        <div className="ins__group">
          <h2 className="ins__label">{t("ins.mode")}</h2>
          <Segmented label={t("ins.mode")} value={lossless ? "lossless" : "lossy"} onChange={selectMode}
            options={[
              { value: "lossy", label: t("mode.lossy"), disabled: !choices(false).some(supported) },
              { value: "lossless", label: t("ac.lossless"), disabled: !choices(true).some(supported) },
            ]} />
          <p className="ins__explain">{t(lossless ? "ac.losslessHint" : "ac.lossyHint")}</p>
        </div>
        <div className="ins__group">
          <div className="ins__label">{t("ins.codec")}</div>
          <Segmented<AudioFileCodec> label={t("ins.codec")} value={codec}
            options={choices(lossless).map(value => ({ value, label: audioFormats[value].label, disabled: !supported(value) }))}
            onChange={value => update(lossless ? { losslessCodec: value } : { lossyCodec: value })} />
          <p className="ins__explain">{t("ac.codec." + codec)}</p>
          {!supported(codec) && <span className="small bad-text">{t("issue.audioEncoderUnavailable", { codec: format.label })}</span>}
          {issue && <p className="small bad-text" role="alert">{t(issue)}</p>}
        </div>
        {codec === "flac" && (
          <div className="ins__group">
            <div className="ins__label">{t("ac.flacLevels")}</div>
            <Segmented<FlacLevel> label={t("ac.flacLevels")} value={flacLevel} onChange={flacLevel => update({ flacLevel })}
              options={FLAC_LEVELS.map(value => ({ value, label: t("ac.flac." + value) + " · " + value }))} />
            <p className="ins__explain">{t("ac.flacHint")}</p>
          </div>
        )}
        {!lossless && (
          <div className="ins__group">
            <div className="ins__label">{t("ac.quality")}</div>
            <Segmented label={t("ac.quality")} value={preset} onChange={key => update({ rate: presetRates[key] })}
              options={[
                { value: "high", label: t("ac.high") }, { value: "balanced", label: t("q.balanced") },
                { value: "small", label: t("q.small") }, { value: "custom", label: t("q.custom") },
              ]} />
            <div className="ins__readout">
              <span className="muted">{t("audio.bitrate")}</span>
              <select className="select" aria-label={t("audio.bitrate")} value={rate} onChange={e => {
                const value = Number(e.target.value);
                update({ rate: value, customRate: Object.values(presets).includes(value) ? customRate : value });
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
              onChange={e => e.target.value === "custom" ? void choose() : update({ folder: null })}>
              <option value="besideSource">{t("ac.beside")}</option>
              <option value="custom">{t("out.custom")}</option>
            </select>
            <IconButton label={t("out.choose")} onClick={choose}><FolderOpen size={16} /></IconButton>
          </div>
          {folder !== undefined && <div><Button size="sm" variant="ghost" onClick={() => update({ folder: undefined })}>{t("ac.reset")}</Button></div>}
          <Check checked={output.keepMetadata} onChange={keepMetadata => update({ keepMetadata })}>{t("ac.metadata")}</Check>
          <p className="ins__explain">{t("ac.hint")}</p>
        </div>
      </div>
      <div className="summary" aria-live="polite">
        <div className="ins__label">{t("ins.summary")}</div>
        <div className="summary__line"><ShieldCheck size={14} className="ok-text" /><span>{t("sum.keepSource")}</span></div>
        <div className="summary__line"><AudioLines size={14} /><span>
          <strong>{format.label}</strong> · {lossless ? t("ac.lossless") : rate + " kbps"}
          {codec === "flac" && " · " + t("ac.flacLevel", { n: flacLevel })}
        </span></div>
        {lossless && <div className="summary__line"><Gauge size={14} /><span>{t("ac.verify")}</span></div>}
        <div className="summary__line"><Ruler size={14} /><span>{estimate ? t("sum.sizeEstimate", { size: bytes(estimate) }) : t("sum.sizeUnknown")}</span></div>
        <div className="summary__line"><FolderOpen size={14} /><span>{t("sum.where", { where })}</span></div>
      </div>
    </aside>
  );
}

export function AudioView() {
  const { rows, lossless, losslessCodec, flacLevel, lossyCodec, rate, folder, keepMetadata, busy } = useAudio();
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
  const codec = lossless ? losslessCodec : lossyCodec;
  const available = encoders.includes(audioFormats[codec].encoder);
  const dest = destination(defaults, folder);
  const output: OutputSettings = { ...defaults, dir: dest ? "custom" : "besideSource", customDir: dest,
    keepMetadata: keepMetadata ?? defaults.keepMetadata, conflict: "rename" };
  const ready = rows.filter(r => r.track);
  const blocked = ready.some(r => audioIssue(r.track!, codec));
  const estimate = !lossless && ready.length && ready.every(durationOf)
    ? ready.reduce((total, row) => total + durationOf(row)! * rate * 125, 0) : null;
  const canStart = !busy && available && ready.length > 0 && !blocked;
  async function start() {
    if (!canStart || useAudio.getState().busy) return;
    const specs: JobSpec[] = ready.map(({ path, track }) => ({
      kind: "audio", input: path, streamIndex: track!.index, codec, output,
      ...(!lossless && { bitrateKbps: rate }),
      ...(codec === "flac" && { flacLevel }),
    }));
    update({ busy: true });
    try {
      await api.enqueue(specs);
      update({ rows: rows.filter(r => !r.track) });
      toast.success(t("queue.addedCount", { n: specs.length }));
    } catch (err) {
      toast.error(String(err));
    } finally {
      update({ busy: false });
    }
  }
  return (
    <MediaWorkspace kind="audio" count={rows.length} busy={busy} pickFiles={pickAudio} addPaths={load}
      inspector={<AudioInspector codec={codec} encoders={encoders} output={output} estimate={estimate} />}>
      {rows.length > 0 && (
        <section aria-label={t("staged.title")}>
          <div className="section__head">
            <span className="section__title">{t("staged.title")}</span>
            <span className="section__meta">{t("staged.fileCount", { n: rows.length })}</span>
            <span className="grow" />
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => update({ rows: [] })}>{t("staged.clear")}</Button>
          </div>
          <div className="list">
            {rows.map(row => <AudioRow key={row.path} row={row} codec={codec} rate={rate} busy={busy} />)}
          </div>
          <div className="start-bar">
            <Button variant="primary" size="lg" disabled={!canStart} onClick={start}>{t(paused ? "staged.queue" : "ac.run", { n: ready.length })}</Button>
            <span className="small muted grow">{available ? t(paused ? "staged.pausedHint" : "staged.startHint") : t("issue.audioEncoderUnavailable", { codec })}</span>
          </div>
        </section>
      )}
    </MediaWorkspace>
  );
}
