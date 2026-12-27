import { useEffect, useRef, useState } from "react";
import { Pause, Play } from "lucide-react";
import { Button, Dialog, Segmented, Slider, Spinner } from "../components/ui";
import { api, nextTrialId } from "../lib/api";
import { clock, parseTime, timecode } from "../lib/format";
import { t } from "../lib/i18n";
import type { Job } from "../lib/types";

// Both stereo pairs come from a single FFmpeg timeline. Keep them on the
// same Web Audio clock and crossfade gains only, never seek on an A/B switch.
function decode(raw: ArrayBuffer) {
  const pcm = new Float32Array(raw);
  if (!pcm.length || pcm.length % 4) throw Error(t("backend.listenFailed"));
  return [0, 2].map(offset => {
    const buffer = new AudioBuffer({ numberOfChannels: 2, sampleRate: 48000, length: pcm.length / 4 });
    for (let ch = 0; ch < 2; ch++) {
      const dst = buffer.getChannelData(ch);
      for (let i = 0; i < dst.length; i++) dst[i] = pcm[i * 4 + offset + ch];
    }
    return buffer;
  });
}

function playback(ctx: AudioContext, buffers: AudioBuffer[], track: number, offset: number) {
  const when = ctx.currentTime + 0.03;
  const nodes = buffers.map((buffer, i) => {
    const src = ctx.createBufferSource();
    const gain = ctx.createGain();
    src.buffer = buffer;
    gain.gain.value = Number(i === track);
    src.connect(gain).connect(ctx.destination);
    src.start(when, offset);
    return { src, gain };
  });
  return {
    position: () => offset + Math.max(0, ctx.currentTime - when),
    select: (n: number) => nodes.forEach(({ gain }, i) => {
      gain.gain.setTargetAtTime(Number(i === n), ctx.currentTime, 0.004);
    }),
    stop: () => nodes.forEach(({ src, gain }) => { src.stop(); gain.disconnect(); }),
  };
}

export function AudioCompare({ job, close }: { job: Job; close: () => void }) {
  const player = useRef<ReturnType<typeof playback> | null>(null);
  const context = useRef<AudioContext | null>(null);
  const [track, setTrack] = useState(0);
  const [clip, setClip] = useState({ start: 0 });
  const [start, setStart] = useState("0:00");
  const [buffers, setBuffers] = useState<AudioBuffer[]>();
  const [pos, setPos] = useState(0);
  const [error, setError] = useState("");
  const [playing, setPlaying] = useState(false);
  const length = buffers?.[0].duration ?? 0;
  const total = job.source?.duration;
  const time = parseTime(start);

  useEffect(() => {
    const id = nextTrialId();
    let alive = true;
    setBuffers(undefined);
    setError("");
    setPos(0);
    setPlaying(false);
    api.audioCompare(job.id, clip.start, id).then(data => {
      if (alive) setBuffers(decode(data));
    }).catch(e => { if (alive) setError(String(e)); });
    return () => {
      alive = false;
      void api.trialCancel(id).catch(() => {});
      player.current?.stop();
      player.current = null;
    };
  }, [job.id, clip]);
  useEffect(() => () => { void context.current?.close(); }, []);
  useEffect(() => {
    if (!playing) return;
    const timer = setInterval(() => {
      const p = player.current;
      if (!p) return;
      const at = p.position();
      if (at >= length) {
        p.stop();
        player.current = null;
        setPlaying(false);
      }
      setPos(Math.min(at, length));
    }, 50);
    return () => clearInterval(timer);
  }, [playing, length]);

  function seek(at: number, play: boolean) {
    player.current?.stop();
    player.current = null;
    setPos(at);
    setPlaying(play);
    if (!play || !buffers) return;
    try {
      const ctx = context.current ??= new AudioContext();
      void ctx.resume().catch(() => setError(t("backend.listenFailed")));
      player.current = playback(ctx, buffers, track, at >= length ? 0 : at);
    } catch { setError(t("backend.listenFailed")); }
  }

  return <Dialog open onClose={close} title={t("listen.title")}>
    <div className="dialog__body block">
      <strong>{job.name}</strong>
      <span className="small muted">{t("listen.hint")}</span>
      {error ? <div className="issue issue--bad" role="alert">{error}</div> : !buffers
        ? <div className="row" role="status"><Spinner /> {t("listen.loading")}</div>
        : <>
          <Segmented label={t("listen.title")} value={track} options={[
            { value: 0, label: t("listen.a") }, { value: 1, label: t("listen.b") },
          ]} onChange={n => { player.current?.select(n); setTrack(n); }} />
          <Slider min={0} max={length} value={pos} step={0.01} label={t("listen.position")} onChange={v => seek(v, playing)} />
          <div className="row row--wrap">
            <Button variant="primary" onClick={() => seek(player.current?.position() ?? pos, !playing)}>
              {playing ? <Pause size={14} /> : <Play size={14} />}{t(playing ? "listen.pause" : "listen.play")}
            </Button>
            <span className="listen-time">{timecode(clip.start + pos)} / {timecode(clip.start + length)}</span>
          </div>
        </>}
      {(!total || total > 12 || error) && <form className="row row--wrap" onSubmit={e => {
        e.preventDefault();
        if (time != null && time >= 0 && (!total || time < total)) setClip({ start: time });
      }}>
        <label className="row">{t("listen.range")}
          <input className="input" size={9} value={start} onChange={e => setStart(e.target.value)} />
        </label>
        {total != null && <span className="small muted">/ {clock(total)}</span>}
        <Button type="submit" disabled={time == null || time < 0 || (!!total && time >= total)}>{t("listen.load")}</Button>
      </form>}
    </div>
    <div className="dialog__actions"><Button onClick={close}>{t("common.close")}</Button></div>
  </Dialog>;
}
