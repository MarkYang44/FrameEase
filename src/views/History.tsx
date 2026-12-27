import { useEffect, useState, type ReactNode } from "react";
import { History } from "lucide-react";
import { Button, Dialog, Spinner } from "../components/ui";
import { api } from "../lib/api";
import { bytes, fileName, humanDuration } from "../lib/format";
import { t } from "../lib/i18n";
import { isActive, type HistoryRow, type JobState } from "../lib/types";

const completed = ["done", "failed", "skipped", "cancelled"];
export const noFilter = { text: "", state: "" };
type Filter = typeof noFilter;

export function matches(f: Filter, state: JobState, ...fields: (string | null | undefined)[]) {
  if (f.state && !(f.state === "active" ? isActive(state) : state === f.state)) return false;
  const q = f.text.trim().toLowerCase();
  return !q || fields.some(v => v?.toLowerCase().includes(q));
}

export function Filters({ value, change, history, children }: {
  value: Filter; change: (filter: Filter) => void; history?: boolean; children?: ReactNode;
}) {
  const choices = history ? completed : ["active", "waiting", "needsInput", ...completed];
  return <div className="row row--wrap filters">
    <input type="search" className="input" aria-label={t("filter.search")} placeholder={t("filter.placeholder")} title={t("filter.search")}
      value={value.text} onChange={e => change({ ...value, text: e.target.value })} />
    <select className="select" aria-label={t("filter.status")} value={value.state} onChange={e => change({ ...value, state: e.target.value })}>
      <option value="">{t("filter.all")}</option>
      {choices.map(s => <option key={s} value={s}>{t(s === "active" ? "filter.active" : "state." + s)}</option>)}
    </select>
    {children}
  </div>;
}

export function HistoryButton() {
  const [open, setOpen] = useState(false);
  return <>
    <Button variant="ghost" onClick={e => { e.currentTarget.focus(); setOpen(true); }}>
      <History size={15} /> {t("history.title")}
    </Button>
    {open && <HistoryDialog close={() => setOpen(false)} />}
  </>;
}

function HistoryDialog({ close }: { close: () => void }) {
  const [filter, setFilter] = useState(noFilter);
  const [rows, setRows] = useState<HistoryRow[]>();
  const [error, setError] = useState("");
  useEffect(() => {
    let alive = true;
    api.history().then(data => { if (alive) setRows(data); }, e => { if (alive) setError(String(e)); });
    return () => { alive = false; };
  }, []);
  const results = rows?.filter(r => matches(filter, r.status, r.source, r.output, r.encoder, r.params));
  return <Dialog open wide title={t("history.title")} onClose={close}>
    <div className="dialog__body block">
      <span className="small muted">{t("history.hint")}</span>
      <Filters history value={filter} change={setFilter} />
      {error ? <div className="issue issue--bad" role="alert">{error}</div> : !results ? <Spinner />
        : !results.length ? <span role="status">{t(rows?.length ? "filter.none" : "history.none")}</span>
        : <div className="result-list selectable">
          {results.map((r, i) => <details key={r.time + r.source + i} className="result-row">
            <summary>
              <strong>{fileName(r.source)}</strong>
              <span className="item__sub">
                <span className={r.status === "failed" ? "bad-text" : ""}>{t("state." + r.status)}</span>
                <span>{r.time}</span><span>{r.encoder}</span>{r.outputSize != null && <span>{bytes(r.outputSize)}</span>}
              </span>
            </summary>
            <div className="small">{r.source}</div>
            {r.output && <div className="small">→ {r.output}</div>}
            <div className="small muted">{r.params} {r.elapsed != null && humanDuration(r.elapsed)}</div>
            {r.error && <div className="small bad-text">{r.error}</div>}
          </details>)}
        </div>}
    </div>
    <div className="dialog__actions"><Button onClick={close}>{t("common.close")}</Button></div>
  </Dialog>;
}
