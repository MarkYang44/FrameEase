import { useEffect, useMemo, useRef, useState } from "react";
import { FlaskConical } from "lucide-react";
import { Button, Dialog, Field, Segmented, Spinner } from "../components/ui";
import { api, nextTrialId, on } from "../lib/api";
import { audioIssue, recommend, singleAudio, type AudioRow } from "../lib/audio";
import { bytes, fileName, middleTruncate, ratioLabel } from "../lib/format";
import { notice, t } from "../lib/i18n";
import { FLAC_LEVELS, type AudioPrefs, type FlacLevel, type FlacTrial } from "../lib/types";

type Sample = { row: AudioRow; result: FlacTrial };
type Props = { rows: AudioRow[]; busy: boolean; prefs: AudioPrefs; save: (p: Partial<AudioPrefs>) => void };

function comparison(samples: Sample[], i: number) {
  let size = 0, original = 0, seconds = 0;
  for (const { row, result } of samples) {
    size += result.levels[i].estFullBytes;
    seconds += result.levels[i].encodeSecs;
    original += row.info!.size;
  }
  const ratio = ratioLabel(size, original);
  return { size, seconds, change: t(ratio.smaller ? "job.saved" : "job.grew", { p: ratio.text }) };
}

export function FlacTrialButton({ rows, busy, prefs, save }: Props) {
  const [open, setOpen] = useState(false);
  const [level, setLevel] = useState(prefs.flacLevel);
  const [progress, setProgress] = useState<number | null>(null);
  const [samples, setSamples] = useState<Sample[]>([]);
  const [errors, setErrors] = useState<string[]>([]);
  const [selection, setSelection] = useState("");
  const active = useRef<number | null>(null);
  const smart = prefs.mode === "smart";
  const eligible = useMemo(() => rows.filter(r => r.track &&
    (smart ? recommend(r.track) === "flac" : !audioIssue(r.track, "flac"))), [rows, smart]);
  const selected = selection ? samples.filter(s => s.row.path === selection) : samples;
  const running = progress != null;

  function cancel() {
    const id = active.current;
    active.current = null;
    if (id != null) void api.trialCancel(id).catch(() => {});
    setProgress(null);
  }
  useEffect(() => cancel, []);

  async function run() {
    if (active.current != null) return;
    setErrors([]);
    setProgress(0);
    const done: Sample[] = [];
    const failed: string[] = [];
    let offset = 0;
    const subscribed = on<[number, number, number]>("fe://trial", ([id, n]) => {
      if (id === active.current) setProgress(offset + n);
    });
    try {
      for (const row of eligible) {
        const id = nextTrialId();
        active.current = id;
        try {
          const result = await api.flacTrial(row.path, row.track!.index, id);
          if (active.current !== id) return;
          done.push({ row, result });
        } catch (e) {
          if (active.current !== id) return;
          let detail = String(e);
          try { detail = notice("err", JSON.parse(detail)); } catch { /* raw backend diagnostic */ }
          failed.push(fileName(row.path) + " · " + detail);
        }
        offset += FLAC_LEVELS.length;
        setProgress(offset);
      }
      active.current = null;
      setSamples(done);
      setErrors(failed);
      setProgress(null);
    } finally {
      void subscribed.then(off => off());
    }
  }
  if (!eligible.length) return null;
  const close = () => { cancel(); setOpen(false); };
  const comparable = selected.every(s => singleAudio(s.row));
  return <>
    <Button variant="ghost" disabled={busy} onClick={e => {
      e.currentTarget.focus();
      setOpen(true);
      setSamples([]);
      setErrors([]);
      setSelection("");
      setLevel(prefs.flacLevel);
    }}>
      <FlaskConical size={15} /> {t("ac.trial")}
    </Button>
    <Dialog open={open} title={t("ac.trial")} onClose={close}>
      <div className="flac-trial">
        <p className="small muted">{t("ac.samplePlan", { n: eligible.length, total: rows.length })}</p>
        {running && <div className="row" role="status">
          <Spinner /> {t("ac.sampling", { n: progress, total: eligible.length * FLAC_LEVELS.length })}
        </div>}
        {!!errors.length && <div className="small bad-text" role="alert">{t("ac.trialErrors", { n: errors.length })} · {errors[0]}</div>}
        {!!selected.length && <>
          {samples.length > 1 && <select className="select" aria-label={t("ac.trialScope")} value={selection}
            onChange={e => setSelection(e.target.value)}>
            <option value="">{t("ac.trialTotal", { n: samples.length })}</option>
            {samples.map(({row}, i) => <option key={row.path} value={row.path} title={row.path}>
              {i + 1} · {middleTruncate(fileName(row.path))}
            </option>)}
          </select>}
          <table className="table trial-table">
            <thead><tr>
              <th scope="col">{t("ac.level")}</th>
              <th scope="col">{t("ac.trialTime")}</th>
              <th scope="col">{t("ac.trialSize")}</th>
            </tr></thead>
            <tbody>{FLAC_LEVELS.map((n, i) => {
              const { size, change, seconds } = comparison(selected, i);
              return <tr key={n} data-chosen={n === level}>
                <th scope="row">{n}</th>
                <td>{t("time.seconds", { n: seconds.toFixed(2) })}</td>
                <td>{bytes(size)}{comparable && <div className="small">{change}</div>}</td>
              </tr>;
            })}</tbody>
          </table>
          <p className="small muted">{t("ac.trialNote")}{!comparable && " " + t("ac.noRatio")}</p>
          {smart || eligible.length === rows.length ?
            <Field label={t("ac.applyHint")}>
              <Segmented<FlacLevel> value={level} label={t("ac.flacLevels")} onChange={setLevel}
                options={FLAC_LEVELS.map(value => ({value, label: t("ac.flac." + value) + " · " + value}))} />
            </Field> : <p className="small muted">{t("ac.mixedHint")}</p>}
        </>}
        <div className="dialog__actions">
          <Button onClick={running ? cancel : close}>{t(running ? "trial.cancel" : "common.close")}</Button>
          {!running && !samples.length && <Button data-autofocus variant="primary" onClick={run}>{t("trial.run")}</Button>}
          {!!samples.length && (smart || eligible.length === rows.length) &&
            <Button variant="primary" onClick={() => {
              save({ mode: smart ? "smart" : "lossless", losslessCodec: "flac", flacLevel: level });
              close();
            }}>{t("ac.applyLevel", { n: level })}</Button>}
        </div>
      </div>
    </Dialog>
  </>;
}
