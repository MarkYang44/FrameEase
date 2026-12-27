import { useEffect, useRef, useState } from "react";
import { Sparkles } from "lucide-react";
import { Button, Check, Dialog, Spinner } from "../components/ui";
import { api, nextTrialId, on } from "../lib/api";
import { bytes, codecLabel, fileName } from "../lib/format";
import { t } from "../lib/i18n";
import { useStore, type VideoPick } from "../lib/store";
import type { MediaInfo } from "../lib/types";
import { canSuggest, minimumSavings, qualityText } from "../lib/video";
import { trialError } from "./Trial";

type Row = { info: MediaInfo; name: string; checked: boolean; pick?: VideoPick; score?: string; note?: string };

export function pickLabel(p: VideoPick) {
  return [codecLabel(p.codec), qualityText(p.quality, p.encoder), "≈ " + bytes(p.bytes)].join(" · ");
}

export function SmartVideo() {
  const [open, setOpen] = useState(false);
  return <>
    <Button variant="ghost" onClick={e => { e.currentTarget.focus(); setOpen(true); }}>
      <Sparkles size={15} /> {t("smart.title")}
    </Button>
    {open && <Suggestions close={() => setOpen(false)} />}
  </>;
}

function Suggestions({ close }: { close: () => void }) {
  const settings = useStore(s => s.settings);
  const [files] = useState(() => useStore.getState().staged.filter(s => s.info));
  const [rows, setRows] = useState<Row[]>([]);
  const [progress, setProgress] = useState("");
  const active = useRef<number | null>(null);
  const selected = rows.filter(r => r.checked && r.pick);

  function stop() {
    const id = active.current;
    active.current = null;
    if (id != null) void api.trialCancel(id).catch(() => {});
  }
  useEffect(() => stop, []);

  async function run() {
    if (!settings || active.current !== null) return;
    const subscribed = on<[number, number, number]>("fe://trial", ([id, done, total]) => {
      if (id === active.current) setProgress(t("trial.progress", { done, total }));
    });
    try {
      for (const { info, path } of files.slice(rows.length)) {
        if (!info) continue;
        const id = active.current = nextTrialId();
        setProgress(t("trial.running"));
        const row: Row = { info, name: fileName(path), checked: false };
        try {
          const r = await api.trialRun({ mode: "smart", requestId: id, path, settings, start: 0, duration: 3, metrics: true });
          const { video: codec, encoder } = r.summary;
          const rec = r.recommendation;
          const best = rec?.candidates.find(c => c.encoder === encoder && c.level === rec.level);
          if (!rec || !best || (codec !== "h264" && codec !== "hevc" && codec !== "av1")) throw "trialNoMetrics";
          const { level, quality, estFullBytes: size } = best;
          const min = minimumSavings(settings);
          row.pick = { codec, encoder: best.encoder, level, quality, bytes: size };
          row.score = rec.metric + " " + best.score.toFixed(rec.metric === "SSIM" ? 4 : 2) + " " + t("smart.target", { n: rec.threshold });
          if (!rec.qualityMet) row.note = t("smart.below");
          else if (size >= info.size) row.note = t("smart.noSpace");
          else if (!info.readableUntil && min != null && size * 100 > info.size * (100 - min)) row.note = t("trial.belowMin", { min });
          row.checked = !row.note;
        } catch (e) {
          row.note = trialError(String(e));
        }
        if (id !== active.current) return;
        setRows(prev => [...prev, row]);
      }
      active.current = null;
      setProgress("");
    } finally {
      void subscribed.then(off => off());
    }
  }

  const eligible = settings && files.some(f => canSuggest(settings, f.info?.video.find(v => !v.attachedPic)));
  const remaining = files.length - rows.length;
  return <Dialog open wide title={t("smart.title")} onClose={close}>
    <div className="dialog__body block">
      <span>{t("smart.hint")}</span>
      {!eligible && <div className="issue">{t("issue.trialNotComparable")}</div>}
      {rows.length > 0 && <div className="result-list">
        {rows.map((r, i) => <div key={i} className="result-row">
          <Check checked={r.checked} disabled={!r.pick} onChange={checked => setRows(rows.map(x => x === r ? { ...x, checked } : x))}>
            {r.name}
          </Check>
          {r.pick && <span className="small">{pickLabel(r.pick)} · {r.score}</span>}
          {r.note && <span className={r.pick ? "small" : "small bad-text"}>{r.note}</span>}
        </div>)}
      </div>}
      {progress && <div className="row row--wrap" role="status">
        <Spinner /> {t("smart.working", { n: rows.length + 1, total: files.length })} · {progress}
        <span className="small muted">{fileName(files[rows.length]?.path ?? "")}</span>
      </div>}
      <span className="small muted">{t("smart.scope")}</span>
    </div>
    <div className="dialog__actions">
      <Button onClick={close}>{t("common.close")}</Button>
      {progress ? <Button onClick={() => { stop(); setProgress(""); }}>{t("trial.cancel")}</Button>
        : eligible && remaining > 0 && <Button variant={selected.length ? "default" : "primary"} onClick={run}>{t("smart.start", { n: remaining })}</Button>}
      {!progress && rows.length > 0 && <Button variant="primary" disabled={!selected.length} onClick={() => {
        useStore.getState().setPicks(new Map(selected.map(r => [r.info, r.pick])));
        close();
      }}>{t("smart.apply", { n: selected.length })}</Button>}
    </div>
  </Dialog>;
}
