import { isAudioJob } from "../lib/batch";
import { useState, type ReactNode } from "react";
import { FileMusic, FilePlus2, Film, FolderPlus, Music } from "lucide-react";
import { pickPaths } from "../lib/api";
import { t } from "../lib/i18n";
import { useStore } from "../lib/store";
import { Button, Check } from "../components/ui";
import { useMaterial } from "../components/Material";
import { QueueSection } from "./Queue";
import { HistoryButton } from "./History";

type Props = {
  kind: "audio" | "convert";
  count: number;
  busy?: boolean;
  pickFiles: () => Promise<string[]>;
  addPaths: (paths: string[]) => Promise<void>;
  toolbar?: ReactNode;
  inspector: ReactNode;
  children: ReactNode;
};

/** Both workflows share the same drop target, responsive panes and queue controls. */
export function MediaWorkspace({ kind, count, busy, pickFiles, addPaths, toolbar, inspector, children }: Props) {
  const audio = kind === "audio";
  const hasJobs = useStore(st => st.order.some(id => st.jobs[id] && isAudioJob(st.jobs[id]) === audio));
  const recursiveScan = useStore(st => st.config?.recursiveScan ?? false);
  const skipDuplicates = useStore(st => st.config?.skipDuplicates !== false);
  const setConfig = useStore(st => st.setConfig);
  const [showOutput, setShowOutput] = useState(false);
  const empty = !count && !hasJobs;
  const { solid } = useMaterial();
  const DropIcon = audio ? Music : Film;
  const AddIcon = audio ? FileMusic : FilePlus2;
  const controls = (
    <>
      <Button glass={empty && !solid} variant={count ? "default" : "primary"} disabled={busy} onClick={async () => addPaths(await pickFiles())}>
        {!empty && <AddIcon size={16} />} {t(audio ? "ac.add" : "add.files")}
      </Button>
      <Button glass={empty && !solid} disabled={busy} onClick={async () => addPaths(await pickPaths({ directory: true, multiple: true }))}>
        {!empty && <FolderPlus size={16} />} {t("add.folder")}
      </Button>
    </>
  );
  const options = (
    <>
      <Check checked={recursiveScan} onChange={checked => setConfig(c => { c.recursiveScan = checked; })}>
        {t("add.recursive")}
      </Check>
      <Check checked={skipDuplicates} onChange={checked => setConfig(c => { c.skipDuplicates = checked; })}>
        <span title={t("batch.duplicateHint")}>{t("batch.skip")}</span>
      </Check>
    </>
  );

  return (
    <div className="convert" data-pane={showOutput ? "output" : "queue"}>
      <div className="pane-switch" role="group" aria-label={t(audio ? "nav.audio" : "nav.convert")}>
        <button type="button" aria-pressed={!showOutput} onClick={() => setShowOutput(false)}>{t("queue.title")}</button>
        <button type="button" aria-pressed={showOutput} onClick={() => setShowOutput(true)}>{t("ins.output")}</button>
      </div>
      <div className="work" aria-busy={busy}>
        {empty ? (
          <div className="drop">
            <div>
              <DropIcon className="drop__icon" strokeWidth={1.4} aria-hidden="true" />
              <div className="drop__title">{t(audio ? "ac.drop" : "add.dropTitle")}</div>
              <p className="drop__hint">{t(busy ? "ac.busy" : audio ? "ac.dropHint" : "add.dropHint")}</p>
              <div className="row row--wrap" style={{ justifyContent: "center" }}>{controls}</div>
              <div className="row row--wrap import-options">{options}</div>
              <HistoryButton />
            </div>
          </div>
        ) : (
          <>
            <div className="toolbar">
              {controls}
              <div className="row row--wrap toolbar-options">{options}</div>
              <span className="toolbar__grow" />
              {busy && <span className="small muted" role="status">{t("ac.busy")}</span>}
              {toolbar}
            </div>
            {children}
            <QueueSection audio={audio} />
          </>
        )}
      </div>
      {inspector}
    </div>
  );
}
