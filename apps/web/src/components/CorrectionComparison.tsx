import { useTranslation } from "react-i18next";
import { Button } from "@fluentui/react-components";
import {
  useIsMutating,
  useMutation,
  useQuery,
  useQueryClient,
  type MutationKey,
} from "@tanstack/react-query";
import type { MeasurementReportReference } from "../api/agent";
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

interface AssessmentResult {
  correction_id: string;
  retest_report_id: string;
  retest_target_id: string;
  assessed_at: string;
  verdict: "corrected" | "still_inaccurate" | "insufficient_evidence";
  reason: string;
  evidence_quote: string | null;
}

export function CorrectionComparison({
  tenantId,
  projectId,
  reportId,
  retestReportId,
  canWrite,
  onAsk,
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
  onAsk: (reference: MeasurementReportReference) => void;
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
  const cache = useQueryClient();
  const previous = new Map(
    original.filter(canDiscussSample).map((s) => [s.target_id, s]),
  );
  const paired = new Map(
    pairs
      .filter(({ current }) => canDiscussSample(current))
      .map((pair) => [pair.previous.target_id, pair.current]),
  );
  const rows = (tasks.data ?? []).filter(
    (task) =>
      previous.has(task.target_id) && isMeasurementFocus(task, [target]),
  );
  const key = [...queryKey, "assess", retestReportId];
  const checks = useQuery({
    queryKey: key,
    enabled:
      !!retestReportId && rows.some((task) => paired.has(task.target_id)),
    queryFn: ({ signal }) => {
      const params = new URLSearchParams({
        report_id: reportId,
        retest_report_id: retestReportId!,
      });
      return apiFetch<AssessmentResult[]>(`${path}/assess?${params}`, {
        tenantId,
        projectId,
        signal,
      });
    },
    staleTime: 30_000,
    retry: false,
  });
  if (tasks.isError)
    return (
      <Button onClick={() => void tasks.refetch()}>{t("reloadNotes")}</Button>
    );
  if (!rows.length) return null;
  return (
    <details className="impact-evidence">
      <summary>{t("followUp", { count: rows.length })}</summary>
      {checks.isLoading && <p role="status">{t("loadingChecks")}</p>}
      {checks.isEnabled && checks.isError && (
        <Button onClick={() => void checks.refetch()}>
          {t("reloadChecks")}
        </Button>
      )}
      {rows.map((task) => {
        const baseline = previous.get(task.target_id)!;
        const { question, provider, model } = baseline.conditions;
        const sample = paired.get(task.target_id);
        const observed = sample?.observation?.observed_at;
        const later =
          observed && Date.parse(observed) > Date.parse(task.created_at);
        const mentions = decodeVerifiedMentions(sample?.mentions);
        const quotes = [
          ...new Set(
            mentions?.items
              .filter((item) => isMeasurementFocus(item, [target]))
              .map((item) => item.description_quote),
          ),
        ];
        const matches = (row: AssessmentResult) =>
          row.correction_id === task.id &&
          row.retest_report_id === retestReportId &&
          row.retest_target_id === sample?.target_id;
        const saved = checks.data?.find(matches);
        const request =
          !saved &&
          checks.isSuccess &&
          !checks.isFetching &&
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
            {saved && (
              <div role="status">
                <div className="impact-line">
                  <strong>{t(saved.verdict)}</strong>
                  <small>
                    {t("assessedAt", { time: at(saved.assessed_at) })}
                  </small>
                </div>
                <p>
                  {saved.verdict === "insufficient_evidence" &&
                  saved.reason === "source_changed"
                    ? t("sourceChanged")
                    : saved.reason}
                </p>
                {saved.evidence_quote && (
                  <blockquote>{saved.evidence_quote}</blockquote>
                )}
              </div>
            )}
            {saved && canWrite && (
              <Button
                size="small"
                onClick={() =>
                  onAsk({
                    report_id: saved.retest_report_id,
                    question_target_id: saved.retest_target_id,
                    correction_id: saved.correction_id,
                  })
                }
              >
                {t("ask")}
              </Button>
            )}
            {quotes.map(
              (quote) =>
                quote !== saved?.evidence_quote && (
                  <blockquote key={quote}>{quote}</blockquote>
                ),
            )}
            {request && (
              <AssessButton
                key={retestReportId}
                mutationKey={[...key, task.id, request.retest_target_id]}
                assess={async () => {
                  const result = await apiFetch<AssessmentResult>(
                    `${path}/assess`,
                    {
                      tenantId,
                      projectId,
                      method: "POST",
                      body: request,
                    },
                  );
                  if (!matches(result))
                    throw new Error("Unexpected assessment");
                  await cache.cancelQueries({ queryKey: key, exact: true });
                  cache.setQueryData<AssessmentResult[]>(key, (data = []) => [
                    result,
                    ...data.filter((row) => !matches(row)),
                  ]);
                }}
              />
            )}
            {!saved && !quotes.length && (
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

function AssessButton({
  mutationKey,
  assess,
}: {
  mutationKey: MutationKey;
  assess: () => Promise<void>;
}) {
  const { t } = useTranslation("reportCorrection");
  const check = useMutation({ mutationKey, mutationFn: assess });
  const pending = useIsMutating({ mutationKey }) > 0;
  return (
    <div className="impact-line">
      <Button size="small" disabled={pending} onClick={() => check.mutate()}>
        {t(pending ? "assessing" : "assess")}
      </Button>
      {check.isError && <span role="alert">{t("assessFailed")}</span>}
    </div>
  );
}
