import { useEffect } from "react";
import { create } from "zustand";
import { Music, X } from "lucide-react";
import { toast } from "sonner";
import { Button, Field, Segmented } from "../components/ui";
import { api, pickPaths, VIDEO_EXTENSIONS } from "../lib/api";
import { bytes, clock, fileName } from "../lib/format";
import { notice, t } from "../lib/i18n";
import { useStore } from "../lib/store";
import type { AudioStream, JobSpec, ProbeEntry } from "../lib/types";
import { QueueSection } from "./Queue";

const extensions = ["wav", "flac", "aif", "aiff", "mp3", "m4a", "aac", "opus", "ogg", "oga", "wma", "mka", "alac", "caf", "ac3", "amr"];
export const isAudioFile = (path: string) => extensions.includes(path.split(".").pop()?.toLowerCase() ?? "");
export const pickAudio = () => pickPaths({ multiple: true, filters: [
  { name: t("ac.media"), extensions: [...extensions, ...VIDEO_EXTENSIONS] },
  { name: t("common.allFiles"), extensions: ["*"] },
] });

const formats = [
  { value: "aac", label: "AAC · M4A", encoder: "aac" },
  { value: "mp3", label: "MP3", encoder: "libmp3lame" },
  { value: "opus", label: "Opus", encoder: "libopus" },
] as const;
type Format = typeof formats[number]["value"];
type Row = ProbeEntry & { track?: AudioStream };
const useAudio = create<{
  rows: Row[]; codec: Format; rate: number; folder: string | null; busy: boolean;
}>(() => ({ rows: [], codec: "aac", rate: 128, folder: null, busy: false }));
const update = useAudio.setState;

async function load(paths: string[]) {
  if (!paths.length || useAudio.getState().busy) return;
  update({ busy: true });
  try {
    const entries = await api.probeFiles([...new Set(paths)]);
    update(({ rows }) => ({
      rows: [...rows, ...entries.filter(e => !rows.some(r => r.path === e.path)).map(e => ({
        ...e, track: e.info?.audio.find(a => a.default) ?? e.info?.audio[0],
      }))],
    }));
  } catch (err) {
    toast.error(String(err));
  } finally {
    update({ busy: false });
  }
}

function trackLabel(a: AudioStream) {
  return [a.codec.toUpperCase(), a.language, a.title, t("info.channelCount", { n: a.channels }),
    a.bitRate && Math.round(a.bitRate / 1000) + " kbps"].filter(Boolean).join(" · ");
}

export function AudioView() {
  const { rows, codec, rate, folder, busy } = useAudio();
  const caps = useStore(s => s.caps);
  const output = useStore(s => s.settings?.output);
  useEffect(() => {
    const paths = useStore.getState().pendingAudio;
    useStore.setState({ dropHandler: load, pendingAudio: [] });
    void load(paths);
    return () => useStore.setState({ dropHandler: null });
  }, []);
  if (!output) return null;
  const options = formats.map(f => ({ ...f, disabled: !caps?.audioEncoders.includes(f.encoder) }));
  const available = options.some(f => f.value === codec && !f.disabled);
  const dest = folder ?? (output.dir === "custom" ? output.customDir : null);
  const specs: JobSpec[] = rows.flatMap(({ path, track }) => track ? [{
    kind: "audio", input: path, streamIndex: track.index, codec, bitrateKbps: rate,
    output: { ...output, dir: dest ? "custom" : "besideSource", customDir: dest, conflict: "rename" },
  }] : []);
  async function start() {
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
    <div className="page">
      <div className="page__inner">
        <h1 className="page__title">{t("ac.title")}</h1>
        <section className="block">
          <div className="row row--wrap">
            <Button disabled={busy} onClick={async () => load(await pickAudio())}><Music size={15} />{t("ac.add")}</Button>
            <span className="small muted">{busy ? t("ac.busy") : t("ac.drop")}</span>
            <span className="grow" />
            {!!rows.length && <Button variant="ghost" disabled={busy} onClick={() => update({ rows: [] })}>{t("staged.clear")}</Button>}
          </div>
          {rows.map(({ path, info, error, track }) => {
            const duration = track?.duration ?? info?.duration;
            const estimate = duration ? duration * rate * 125 : null;
            return (
              <div className="row row--wrap audio-file" key={path}>
                <div className="grow audio-file__source">
                  <div title={path}>{fileName(path)}</div>
                  <div className="small muted">{info && [clock(duration ?? null), bytes(info.size)].join(" · ")}</div>
                  {!track ? <span className="small bad-text">{error ? notice("err", { code: error }) : t("media.noAudio")}</span>
                    : info && info.audio.length > 1 ? (
                      <select className="select" aria-label={t("audio.tracks")} value={track.index} disabled={busy}
                        onChange={e => update({ rows: rows.map(r => r.path === path ? { ...r, track: info.audio.find(a => a.index === Number(e.target.value)) } : r) })}>
                        {info.audio.map(a => <option key={a.index} value={a.index}>#{a.index} · {trackLabel(a)}</option>)}
                      </select>
                    ) : <span className="small muted">{trackLabel(track)}</span>}
                </div>
                {track && estimate && <span className="small">{t("ac.estimate", { size: bytes(estimate) })}</span>}
                <Button variant="ghost" disabled={busy} aria-label={t("common.remove")} onClick={() => update({ rows: rows.filter(r => r.path !== path) })}><X size={15} /></Button>
              </div>
            );
          })}
        </section>
        <div className="audio-options">
          <Field label={t("audio.codec")}>
            <Segmented<Format> label={t("audio.codec")} value={codec} options={options} onChange={codec => update({ codec })} />
          </Field>
          <Field label={t("audio.bitrate")}>
            <select className="select" aria-label={t("audio.bitrate")} value={rate} onChange={e => update({ rate: Number(e.target.value) })}>
              {[64, 96, 128, 160, 192, 256, 320].map(n => <option key={n} value={n}>{n} kbps</option>)}
            </select>
          </Field>
        </div>
        <section className="block">
          <div className="row row--wrap small">
            <span className="muted">{t("out.location")}</span>
            <span className="audio-file__source">{dest || t("out.beside", { name: output.subfolder })}</span>
            <Button size="sm" onClick={async () => {
              const [dir] = await pickPaths({ directory: true, multiple: false });
              if (dir) update({ folder: dir });
            }}>{t("out.choose")}</Button>
            {folder && <Button size="sm" variant="ghost" onClick={() => update({ folder: null })}>{t("ac.reset")}</Button>}
          </div>
          <span className="small muted">{t("ac.hint")}</span>
          {rows.some(r => (r.track?.channels ?? 0) > 2) && <span className="small">{t("ac.stereo")}</span>}
          {rows.some(r => r.track?.bitRate && r.track.bitRate <= rate * 1000) && <span className="small">{t("ac.larger")}</span>}
          {!available && <span className="bad-text">{t("issue.audioEncoderUnavailable", { codec })}</span>}
          <div><Button variant="primary" size="lg" disabled={busy || !available || !specs.length} onClick={start}>
            {t("ac.run", { n: specs.length })}
          </Button></div>
        </section>
        <QueueSection />
      </div>
    </div>
  );
}
