import { useTranslation } from "react-i18next";
import { Button } from "@fluentui/react-components";
import { useQuery, type QueryKey } from "@tanstack/react-query";
import { apiFetch } from "../api/client";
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
  retestReportId,
  canWrite,
  at,
  target,
  original,
  pairs,
}: {
  tenantId: string;
  projectId: string;
  reportId: string;
  retestReportId?: string;
  canWrite: boolean;
  at: (value: string) => string;
  target: MeasurementTarget;
  original: MeasurementPeriodSample[];
  pairs: ReturnType<typeof compareMeasurements>["matched"];
}) {
  const { t } = useTranslation("reportCorrection");
  const { tasks, queryKey, path } = useReportCorrections(
    tenantId,
    projectId,
    reportId,
  );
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
        const baseline = previous.get(task.target_id)!;
        const { question, provider, model } = baseline.conditions;
        const sample = paired.get(task.target_id);
        const observed = sample?.observation?.observed_at;
        const later =
          observed && Date.parse(observed) > Date.parse(task.created_at);
        const mentions =
          sample && canDiscussSample(sample)
            ? decodeVerifiedMentions(sample.mentions)
            : null;
        const quotes = [
          ...new Set(
            mentions?.items
              .filter((item) => isMeasurementFocus(item, [target]))
              .map((item) => item.description_quote),
          ),
        ];
        const request =
          canWrite &&
          retestReportId &&
          sample &&
          later &&
          mentions?.coverage === "complete" &&
          quotes.length
            ? {
                report_id: reportId,
                correction_id: task.id,
                retest_report_id: retestReportId,
                retest_target_id: sample.target_id,
              }
            : null;
        return (
          <article key={task.id}>
            <div className="impact-line">
              <strong>{question}</strong>
              <small>
                {provider} · {model}
              </small>
            </div>
            {observed && (
              <div className="impact-line">
                <strong>{t(later ? "afterNote" : "beforeNote")}</strong>
                <small>{at(observed)}</small>
              </div>
            )}
            {request ? (
              <Assessment
                queryKey={[...queryKey, "assess", target, request]}
                assess={() =>
                  apiFetch<AssessmentResult>(`${path}/assess`, {
                    tenantId,
                    projectId,
                    method: "POST",
                    body: request,
                  })
                }
                quotes={quotes}
              />
            ) : quotes.length ? (
              quotes.map((quote) => (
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
            <p>
              {t("original")}
              {baseline.observation &&
                ` · ${at(baseline.observation.observed_at)}`}
            </p>
            <blockquote>{task.description_quote}</blockquote>
            <p>
              {t("source")} · {task.source_name} ·{" "}
              <span title={task.source_version_id}>
                {t("version", { version: task.source_version_id.slice(0, 8) })}
              </span>
            </p>
            <blockquote>{task.source_quote}</blockquote>
            {task.source_quote !== task.suggestion && (
              <p>
                {t("suggestion")} · {task.suggestion}
              </p>
            )}
          </article>
        );
      })}
    </details>
  );
}

interface AssessmentResult {
  verdict: "corrected" | "still_inaccurate" | "insufficient_evidence";
  reason: string;
  evidence_quote: string | null;
}

function Assessment({
  queryKey,
  assess,
  quotes,
}: {
  queryKey: QueryKey;
  assess: () => Promise<AssessmentResult>;
  quotes: string[];
}) {
  const { t } = useTranslation("reportCorrection");
  const { data, isFetching, isError, refetch } = useQuery({
    queryKey,
    queryFn: assess,
    enabled: false,
    retry: false,
  });
  return (
    <>
      {data && (
        <div role="status">
          <strong>{t(data.verdict)}</strong>
          <p>
            {data.verdict === "insufficient_evidence" &&
            data.reason === "source_changed"
              ? t("sourceChanged")
              : data.reason}
          </p>
          {data.evidence_quote && (
            <blockquote>{data.evidence_quote}</blockquote>
          )}
        </div>
      )}
      {quotes.map(
        (quote) =>
          quote !== data?.evidence_quote && (
            <blockquote key={quote}>{quote}</blockquote>
          ),
      )}
      {!data && (
        <div className="impact-line">
          <Button
            size="small"
            disabled={isFetching}
            onClick={() => void refetch()}
          >
            {t(isFetching ? "assessing" : "assess")}
          </Button>
          {isError && <span role="alert">{t("assessFailed")}</span>}
        </div>
      )}
    </>
  );
}
