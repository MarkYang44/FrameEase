import { Check, Field, Slider } from "../components/ui";
import { t } from "../lib/i18n";

export function SavingsGuard({ value, onChange, audio = false }: {
  value?: number | null; onChange: (min: number | null) => void; audio?: boolean;
}) {
  return <>
    <Check checked={value != null} onChange={on => onChange(on ? (audio ? 0 : 10) : null)}>{t("out.savings")}</Check>
    {value != null && (
      <Field label={t("out.minimum")} aside={<strong>{value}%</strong>} hint={t(audio ? "ac.savingsHint" : "out.savingsHint")}>
        <Slider label={t("out.minimum")} min={0} max={99} value={value} onChange={onChange} />
      </Field>
    )}
  </>;
}

export function FolderOption({ value, onChange }: { value?: boolean; onChange: (on: boolean) => void }) {
  return <>
    <Check checked={!!value} onChange={onChange}>{t("batch.folders")}</Check>
    {value && <p className="ins__explain">{t("batch.foldersHint")}</p>}
  </>;
}
