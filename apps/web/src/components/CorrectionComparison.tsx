import { useTranslation } from "react-i18next";
import { Button } from "@fluentui/react-components";
import { isMeasurementFocus } from "../api/measurementFocus";
import {
  canDiscussSample,
  type MeasurementPeriodSample,
} from "../api/measurementReports";
import { decodeVerifiedMentions } from "../api/mentions";
import type { MeasurementTarget } from "../api/projects";
import { useReportCorrections } from "./ReportCorrection";
import type { compareMeasurements } from "./impactMetrics";

export function CorrectionComparison({
  tenantId,
  projectId,
  reportId,
  target,
  original,
  pairs,
}: {
  tenantId: string;
  projectId: string;
  reportId: string;
  target: MeasurementTarget;
  original: MeasurementPeriodSample[];
  pairs: ReturnType<typeof compareMeasurements>["matched"];
}) {
  const { t } = useTranslation("reportCorrection");
  const { tasks } = useReportCorrections(tenantId, projectId, reportId);
  if (tasks.isError)
    return (
      <Button onClick={() => void tasks.refetch()}>{t("reloadNotes")}</Button>
    );
  if (!tasks.data?.length) return null;
  const previous = new Map(
    original.filter(canDiscussSample).map((s) => [s.target_id, s]),
  );
  const paired = new Map(
    pairs.map((pair) => [pair.previous.target_id, pair.current]),
  );
  const rows = tasks.data.filter(
    (task) =>
      previous.has(task.target_id) && isMeasurementFocus(task, [target]),
  );
  if (!rows.length) return null;
  return (
    <details className="impact-evidence">
      <summary>{t("followUp", { count: rows.length })}</summary>
      {rows.map((task) => {
        const { question, model } = previous.get(task.target_id)!.conditions;
        const sample = paired.get(task.target_id);
        const observed = sample?.observation?.observed_at;
        const mentions =
          sample && canDiscussSample(sample)
            ? decodeVerifiedMentions(sample.mentions)
            : null;
        const quotes =
          mentions?.items
            .filter((item) => isMeasurementFocus(item, [target]))
            .map((item) => item.description_quote) ?? [];
        return (
          <article key={task.id}>
            <strong>{question}</strong> <small>{model}</small>
            <p>{t("original")}</p>
            <blockquote>{task.description_quote}</blockquote>
            <p>
              {t("source")} · {task.source_name}
            </p>
            <blockquote>{task.source_quote}</blockquote>
            {task.source_quote !== task.suggestion && (
              <p>
                {t("suggestion")} · {task.suggestion}
              </p>
            )}
            {observed && (
              <strong>
                {t(
                  Date.parse(observed) > Date.parse(task.created_at)
                    ? "afterNote"
                    : "beforeNote",
                )}
              </strong>
            )}
            {quotes.length ? (
              [...new Set(quotes)].map((quote) => (
                <blockquote key={quote}>{quote}</blockquote>
              ))
            ) : (
              <p>
                {t(
                  mentions?.coverage === "complete"
                    ? "otherItems"
                    : "needsEvidence",
                )}
              </p>
            )}
          </article>
        );
      })}
    </details>
  );
}
