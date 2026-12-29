import { useLayoutEffect, useRef, useState } from "react";
import { Button, Card, Field, Input } from "@fluentui/react-components";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { useAuth } from "../auth/AuthProvider";
import {
  canDiscussSample,
  getMeasurementReport,
  getMeasurementReportPreview,
  listMeasurementReports,
  saveMeasurementReport,
  type MeasurementPeriodProjection,
  type MeasurementPeriodReportSummary,
  type MeasurementPeriodSample,
  type MeasurementReportQuestionSet,
  type MeasurementReportWindow,
} from "../api/measurementReports";
import {
  RecommendationTrend,
  type RecommendationTrendSample,
} from "../components/RecommendationTrend";
import { RecommendationPlatformComparison } from "../components/RecommendationPlatformComparison";
import { MeasurementImpact } from "../components/MeasurementImpact";
import { useMeasuredQuestions } from "../components/useMeasuredQuestions";
import { sourceLabelKey } from "./measurementMessages";
import { ObservedQueries } from "../components/ObservedQueries";
import { ReportPageAction } from "../components/ReportPageAction";
import { ReportCorrection } from "../components/ReportCorrection";
import { CorrectionComparison } from "../components/CorrectionComparison";
import type { PageAction } from "../components/PageFollowUp";
import { ReportSupplementaryMeasurements } from "./ReportSupplementaryMeasurements";
import { safeOriginalPublicUrl } from "./PublicationLookupPanel";
import "../i18n/measurementReports";
import { reportMeasurementTitle } from "./reportMeasurementTitle";
import { MeasurementReportSearchSection } from "./MeasurementReportSearchSection";
import {
  decodeVerifiedRecommendations,
  type RecommendationItem,
} from "../api/recommendations";
import type { MeasurementReportReference } from "../api/agent";
import { decodeVerifiedMentions, type MentionItem } from "../api/mentions";
import "./MeasurementPeriodReportPanel.css";
import { useProjectQuery, type MeasurementTarget } from "../api/projects";
import { measurementFocusTargets } from "../api/measurementFocus";
import { MeasurementFocusPanel } from "../components/MeasurementFocusPanel";
import { RecommendationFocusComparison } from "../components/RecommendationFocusComparison";
import {
  useLinkClickHandler,
  useLocation,
  useNavigate,
  useSearchParams,
} from "react-router-dom";
import { captureMeasurementReportExport } from "./measurementReportExport";
import { downloadMeasurementReportCsv } from "./measurementReportsCsv";
import "../i18n/measurementReportExport";
import "../i18n/measurementReportPdf";

const knownStatuses = new Set([
  "pending",
  "unknown",
  "observed",
  "refused",
  "missing",
  "failed",
  "login_required",
  "unsupported",
]);

interface AnalysisScope {
  questionTargetId?: string;
  question?: string;
  recommendation?: MeasurementReportReference["recommendation"] & {
    name: string;
  };
  verify?: {
    attempt_id: string | null;
    revision_id?: string;
    mention: Pick<MentionItem, "name" | "kind" | "description_quote">;
  };
  page?: string;
  pageAction?: PageAction;
}

function resolveSelection(
  report: MeasurementPeriodProjection,
  scope: AnalysisScope,
) {
  const selection = scope.recommendation ?? scope.verify;
  if (!selection) return true;
  const samples = report.samples.filter(
    (sample) =>
      sample.target_id === scope.questionTargetId &&
      (sample.attempt_id ?? null) === selection.attempt_id &&
      sample.conditions.question === scope.question,
  );
  if (samples.length !== 1) return false;
  if ("mention" in selection) {
    const [sample] = samples;
    const { name, kind, description_quote } = selection.mention;
    return (
      canDiscussSample(sample) &&
      sample.observation?.provenance?.revision_id === selection.revision_id &&
      sample.observation?.raw_answer.includes(description_quote) &&
      decodeVerifiedMentions(sample.mentions)?.items.filter(
        (item) =>
          item.name === name &&
          item.kind === kind &&
          item.description_quote === description_quote,
      ).length === 1
    );
  }
  const items = decodeVerifiedRecommendations(samples[0].recommendations);
  const matches = items?.filter(
    (item) =>
      item.kind === selection.kind &&
      item.mention_order === selection.mention_order,
  );
  if (matches?.length !== 1 || matches[0].name !== selection.name) return false;
  if (!scope.page) return true;
  const index = matches[0].citation_urls.findIndex(
    (url) => safeOriginalPublicUrl(url) === scope.page,
  );
  if (
    index < 0 ||
    !samples[0].observation?.citations.some(
      (url) => safeOriginalPublicUrl(url) === scope.page,
    )
  )
    return false;
  selection.citation_index = index;
  return true;
}

export function MeasurementPeriodReportPanel({
  tenantId,
  projectId,
  questionSet,
  selectedReportId,
  onSelectReport,
  embedded = false,
  showFocusSettings = true,
}: {
  tenantId: string;
  projectId: string;
  questionSet?: MeasurementReportQuestionSet;
  selectedReportId?: string;
  onSelectReport?: (reportId: string | undefined) => void;
  embedded?: boolean;
  showFocusSettings?: boolean;
}) {
  const { session } = useAuth();
  const navigate = useNavigate();
  const project = useProjectQuery(tenantId, projectId);
  const focusTargets = measurementFocusTargets(project.data?.settings);
  const { t, i18n } = useTranslation("measurementReports");
  const { t: impactT } = useTranslation("measurementImpact");
  const { t: measurementT } = useTranslation("measurement");
  const { state } = useLocation();
  const [search, setSearch] = useSearchParams();
  const [previewBaseline, setPreviewBaseline] = useState("");
  const baselineId = selectedReportId
    ? (search.get("baseline") ?? "")
    : previewBaseline;
  const { t: exportText } = useTranslation("measurementReportExport");
  const { t: pdfText } = useTranslation("measurementReportPdf");
  const [localTargetKey, setLocalTargetKey] = useState<string>();
  const targetKey = (target: MeasurementTarget) =>
    JSON.stringify([target.kind, target.name.trim()]);
  const selectedTargetKey =
    selectedReportId && state?.reportFocus?.reportId === selectedReportId
      ? state.reportFocus.key
      : localTargetKey;
  const selectedTarget =
    focusTargets.find((target) => targetKey(target) === selectedTargetKey) ??
    focusTargets[0] ??
    null;
  const setComparison = (id: string, target: MeasurementTarget) => {
    const key = targetKey(target);
    setLocalTargetKey(key);
    if (!selectedReportId) return setPreviewBaseline(id);
    const next = new URLSearchParams(search);
    if (id) next.set("baseline", id);
    else next.delete("baseline");
    setSearch(next, {
      replace: true,
      state: { ...state, reportFocus: { reportId: selectedReportId, key } },
    });
  };
  const [exportFailed, setExportFailed] = useState(false);
  const [pdfExporting, setPdfExporting] = useState(false);
  const [pdfFailed, setPdfFailed] = useState(false);
  const pdfController = useRef<AbortController | null>(null);
  const [localSelected, setLocalSelected] = useState<string>();
  const [questionFilter, setQuestionFilter] = useState("");
  const selected = onSelectReport ? selectedReportId : localSelected;
  const setSelected = (reportId: string | undefined) => {
    setQuestionFilter("");
    setPreviewBaseline("");
    if (onSelectReport) onSelectReport(reportId);
    else setLocalSelected(reportId);
  };
  const [saving, setSaving] = useState(false);
  const [saveState, setSaveState] = useState<
    | "saved"
    | "saveFailed"
    | "analysisScopeError"
    | "recommendationScopeError"
    | "claimChanged"
  >();
  const [window, setWindow] = useState<MeasurementReportWindow>();
  const [start, setStart] = useState("");
  const [end, setEnd] = useState("");
  const [invalidWindow, setInvalidWindow] = useState(false);
  const saveIntent = useRef<
    | {
        projection: MeasurementPeriodProjection;
        analysisScope?: AnalysisScope;
      }
    | undefined
  >(undefined);
  const scope = [
    session?.user.id,
    session?.operator.id,
    tenantId,
    projectId,
    questionSet?.question_set_id,
    questionSet?.question_set_version_id,
  ];
  const matchesScope = (
    value: Pick<MeasurementPeriodReportSummary, "project_id" | "question_set">,
  ) =>
    value.project_id === projectId &&
    (value.question_set?.question_set_id ?? null) ===
      (questionSet?.question_set_id ?? null) &&
    (value.question_set?.question_set_version_id ?? null) ===
      (questionSet?.question_set_version_id ?? null);
  const enabled = Boolean(session);
  const preview = useQuery({
    queryKey: ["measurement-report-preview", ...scope, window],
    queryFn: () =>
      getMeasurementReportPreview(tenantId, projectId, questionSet, window),
    enabled: enabled && !selected,
    retry: false,
  });
  const history = useQuery({
    queryKey: ["measurement-reports", ...scope],
    queryFn: () => listMeasurementReports(tenantId, projectId, questionSet),
    enabled,
    retry: false,
  });
  const detail = useQuery({
    queryKey: ["measurement-report", ...scope, selected],
    queryFn: () => getMeasurementReport(tenantId, projectId, selected!),
    enabled: enabled && Boolean(selected),
    retry: false,
  });
  const current = selected ? detail : preview;
  const report = current.data;
  const earlier = (history.data?.items ?? []).filter(
    (item) =>
      report &&
      matchesScope(item) &&
      item.report_id !== selected &&
      Date.parse(item.report_window_end_at) <=
        Date.parse(report.report_window_start_at),
  );
  const baseline = useQuery({
    queryKey: ["measurement-report", ...scope, baselineId],
    queryFn: () => getMeasurementReport(tenantId, projectId, baselineId),
    enabled: Boolean(
      selectedTarget && earlier.some((item) => item.report_id === baselineId),
    ),
    retry: false,
  });
  const orderedSamples = [...(report?.samples ?? [])].sort(
    (left, right) =>
      Date.parse(right.observation?.observed_at ?? right.scheduled_at) -
      Date.parse(left.observation?.observed_at ?? left.scheduled_at),
  );
  const questions = [
    ...new Set(orderedSamples.map((sample) => sample.conditions.question)),
  ];
  const activeQuestion = questionFilter;
  const visibleSamples = orderedSamples.filter(
    (sample) =>
      !activeQuestion || sample.conditions.question === activeQuestion,
  );
  const questionTargetId = activeQuestion
    ? visibleSamples[0]?.target_id
    : undefined;
  const hasOptimizationSamples = visibleSamples.some(canDiscussSample);
  const measuredQuestion = useMeasuredQuestions(
    tenantId,
    projectId,
    report && matchesScope(report)
      ? visibleSamples.map((sample) => sample.question_binding)
      : [],
  );
  const questionSource = (sample: MeasurementPeriodSample) => {
    const question = measuredQuestion(sample.question_binding);
    return (
      question && (
        <span>{measurementT(sourceLabelKey(question.source.kind))}</span>
      )
    );
  };
  const recordHref = (sample: MeasurementPeriodSample) => {
    const query = new URLSearchParams({
      tab: "records",
      record: sample.plan_id,
      target: sample.target_id,
    });
    const reference = sample.question_binding?.reference;
    if (reference) {
      query.set("set", reference.question_set_id);
      query.set("version", reference.question_set_version_id);
    }
    if (sample.attempt_id) query.set("attempt", sample.attempt_id);
    if (sample.observation?.provenance)
      query.set("analysisRevision", sample.observation.provenance.revision_id);
    return `/app/${encodeURIComponent(tenantId)}/${encodeURIComponent(projectId)}/measurement?${query}`;
  };
  const recommendations: RecommendationTrendSample[] = visibleSamples.map(
    (sample) => ({
      sampleId: `${sample.target_id}/${sample.attempt_id ?? ""}`,
      recordHref: recordHref(sample),
      observedAt: sample.observation?.observed_at ?? sample.scheduled_at,
      measurement: {
        ...sample.conditions,
        question_binding: sample.question_binding ?? undefined,
      },
      analysisRevisionId: sample.observation?.provenance?.revision_id,
      recommendations: sample.recommendations,
    }),
  );
  const platformRecommendations = recommendations.map((sample, index) => ({
    ...sample,
    // Planned time is not evidence of an actual observation.
    observedAt: visibleSamples[index].observation?.observed_at ?? null,
  }));
  const hasAnswer = (sample: MeasurementPeriodProjection["samples"][number]) =>
    Boolean(sample.observation?.raw_answer.trim());
  const available = visibleSamples.filter(hasAnswer);
  const unavailable = visibleSamples.filter((sample) => !hasAnswer(sample));
  const canWrite = session?.memberships?.some(
    (member) =>
      member.tenant_id === tenantId &&
      ["tenant_admin", "member"].includes(member.role),
  );
  const at = (value: string, timezone = report?.report_timezone ?? "UTC") => {
    try {
      return new Intl.DateTimeFormat(i18n.language, {
        dateStyle: "medium",
        timeStyle: "short",
        timeZone: timezone,
      }).format(new Date(value));
    } catch {
      return value;
    }
  };
  const status = (value: string) =>
    t(knownStatuses.has(value) ? `status_${value}` : "status_other");
  const reportChatHref = ({
    report_id,
    question_target_id,
    recommendation,
    correction_id,
  }: MeasurementReportReference) =>
    `/app/${encodeURIComponent(tenantId)}/${encodeURIComponent(projectId)}/chat?${new URLSearchParams(
      {
        measurementReport: report_id,
        ...(question_target_id
          ? { measurementQuestionTarget: question_target_id }
          : {}),
        ...(correction_id && { measurementCorrection: correction_id }),
        ...(recommendation
          ? {
              measurementAttempt: recommendation.attempt_id ?? "none",
              measurementRecommendationKind: recommendation.kind,
              measurementRecommendationOrder: String(
                recommendation.mention_order,
              ),
              ...(recommendation.citation_index !== undefined && {
                measurementCitationIndex: String(recommendation.citation_index),
              }),
            }
          : {}),
      },
    )}`;
  function openAnalysis(reportId: string, scope?: AnalysisScope) {
    navigate(
      reportChatHref({
        report_id: reportId,
        question_target_id: scope?.questionTargetId,
        recommendation: scope?.recommendation,
      }),
      {
        state: {
          measurementFocus: selectedTarget?.name,
          pageAction: scope?.pageAction,
          verifyMention: scope?.verify?.mention,
        },
      },
    );
  }
  async function save(analyze = false, selectedScope?: AnalysisScope) {
    if (!preview.data || !matchesScope(preview.data) || saving || !canWrite)
      return;
    if (
      analyze &&
      !saveIntent.current?.analysisScope &&
      activeQuestion &&
      !questionTargetId
    ) {
      setSaveState("analysisScopeError");
      return;
    }
    saveIntent.current ??= {
      projection: preview.data,
    };
    if (analyze) {
      if (selectedScope) saveIntent.current.analysisScope = selectedScope;
      else if (
        !saveIntent.current.analysisScope ||
        saveIntent.current.analysisScope.recommendation ||
        saveIntent.current.analysisScope.verify
      )
        saveIntent.current.analysisScope = {
          questionTargetId,
          question: activeQuestion || undefined,
        };
    }
    const intent = saveIntent.current;
    const analysisScope = intent.analysisScope;
    setSaving(true);
    setSaveState(undefined);
    try {
      const saved = await saveMeasurementReport(
        tenantId,
        projectId,
        intent.projection,
      );
      if (!matchesScope(saved)) throw new Error("Report scope mismatch");
      if (analyze && analysisScope && !resolveSelection(saved, analysisScope)) {
        saveIntent.current = undefined;
        setSaveState(
          analysisScope.verify ? "claimChanged" : "recommendationScopeError",
        );
        return;
      }
      if (
        analyze &&
        analysisScope?.question &&
        !saved.samples.some(
          (sample) =>
            sample.target_id === analysisScope.questionTargetId &&
            sample.conditions.question === analysisScope.question,
        )
      ) {
        saveIntent.current = undefined;
        setSaveState("analysisScopeError");
        return;
      }
      saveIntent.current = undefined;
      setSaveState("saved");
      if (analyze) openAnalysis(saved.report_id, analysisScope);
      else {
        setSelected(saved.report_id);
        await history.refetch();
      }
    } catch {
      setSaveState("saveFailed");
    } finally {
      setSaving(false);
    }
  }
  const scopedReport = report && matchesScope(report) ? report : undefined;
  const scopedBaseline =
    baseline.isEnabled && baseline.data && matchesScope(baseline.data)
      ? baseline.data
      : undefined;
  const pdfScope = JSON.stringify([...scope, selected, window]);
  useLayoutEffect(() => {
    setPdfExporting(false);
    setPdfFailed(false);
    return () => {
      pdfController.current?.abort();
      pdfController.current = null;
    };
  }, [pdfScope, scopedReport, current.isError]);

  async function exportPdf() {
    if (
      !scopedReport ||
      current.isPending ||
      current.isError ||
      pdfController.current
    )
      return;
    const controller = new AbortController();
    pdfController.current = controller;
    setPdfFailed(false);
    setPdfExporting(true);
    try {
      const input = captureMeasurementReportExport({
        report: scopedReport,
        view: {
          question: activeQuestion || null,
          target: selectedTarget,
        },
        locale:
          (i18n.resolvedLanguage || i18n.language) === "en" ? "en" : "zh-CN",
      });
      const { downloadMeasurementReportPdf } =
        await import("./measurementReportsPdf");
      if (controller.signal.aborted) return;
      await downloadMeasurementReportPdf(input, { signal: controller.signal });
    } catch {
      if (!controller.signal.aborted) setPdfFailed(true);
    } finally {
      if (pdfController.current === controller) {
        pdfController.current = null;
        if (!controller.signal.aborted) setPdfExporting(false);
      }
    }
  }

  function analyzeRecommendation(
    sample: MeasurementPeriodSample,
    item: RecommendationItem | MentionItem,
    page?: string,
    pageAction?: PageAction,
  ) {
    if (!scopedReport || saving) return;
    const scope: AnalysisScope = {
      questionTargetId: sample.target_id,
      question: sample.conditions.question,
      page,
      pageAction,
      ...("description_quote" in item
        ? {
            verify: {
              attempt_id: sample.attempt_id ?? null,
              revision_id: sample.observation?.provenance?.revision_id,
              mention: {
                name: item.name,
                kind: item.kind,
                description_quote: item.description_quote,
              },
            },
          }
        : {
            recommendation: {
              attempt_id: sample.attempt_id ?? null,
              name: item.name,
              kind: item.kind,
              mention_order: item.mention_order,
            },
          }),
    };
    if (!resolveSelection(scopedReport, scope)) {
      setSaveState(scope.verify ? "claimChanged" : "recommendationScopeError");
      return;
    }
    if (scopedReport.kind === "measurement_period")
      openAnalysis(scopedReport.report_id, scope);
    else void save(true, scope);
  }
  const hasResults = Boolean(
    scopedReport?.samples.length || scopedReport?.search?.samples.length,
  );
  const canSave = hasResults && !selected && canWrite;
  const savedChatHref =
    hasResults && scopedReport?.kind === "measurement_period"
      ? reportChatHref({
          report_id: scopedReport.report_id,
          question_target_id: questionTargetId,
        })
      : "";
  const openSavedChat = useLinkClickHandler(savedChatHref, {
    state: { measurementFocus: selectedTarget?.name },
  });
  const reportActions = (
    <div className="measurement-report-actions">
      {canSave && (
        <Button
          appearance="primary"
          disabled={saving}
          onClick={() => void save(true)}
        >
          {t("analyzeReport")}
        </Button>
      )}
      {savedChatHref && canWrite && (!activeQuestion || questionTargetId) && (
        <Button
          appearance="primary"
          as="a"
          role="link"
          href={savedChatHref}
          onClick={openSavedChat}
        >
          {t("analyzeReport")}
        </Button>
      )}
      <Button
        disabled={current.isFetching || saving}
        onClick={() => {
          void current.refetch();
          void history.refetch();
        }}
      >
        {t("refresh")}
      </Button>
      {hasResults && scopedReport && !current.isError && (
        <Button
          onClick={() => {
            try {
              const input = captureMeasurementReportExport({
                report: scopedReport,
                view: {
                  question: activeQuestion || null,
                  target: selectedTarget,
                },
                locale:
                  (i18n.resolvedLanguage || i18n.language) === "en"
                    ? "en"
                    : "zh-CN",
              });
              downloadMeasurementReportCsv(input);
              setExportFailed(false);
            } catch {
              setExportFailed(true);
            }
          }}
        >
          {exportText("downloadCsv")}
        </Button>
      )}
      {exportFailed && <p role="alert">{exportText("downloadFailed")}</p>}
      {hasResults && !current.isError && (
        <Button disabled={pdfExporting} onClick={() => void exportPdf()}>
          {pdfText(pdfExporting ? "generatingPdf" : "downloadPdf")}
        </Button>
      )}
      {pdfFailed && <p role="alert">{pdfText("downloadFailed")}</p>}
      {selected && (
        <Button onClick={() => setSelected(undefined)}>
          {t(questionSet ? "questionSetBack" : "back")}
        </Button>
      )}
      {canSave && (
        <Button disabled={saving} onClick={() => void save()}>
          {t(saving ? "saving" : "save")}
        </Button>
      )}
      {saveState && (
        <p role={saveState === "saved" ? "status" : "alert"}>
          {saveState === "recommendationScopeError"
            ? t("selectionUnavailable", { ns: "recommendationFocusComparison" })
            : t(saveState)}
        </p>
      )}
      {scopedReport && visibleSamples.length > 0 && !hasOptimizationSamples && (
        <p>{t("analysisPurposeLimitation")}</p>
      )}
      {scopedReport && activeQuestion && !questionTargetId && (
        <p>{t("analysisScopeError")}</p>
      )}
    </div>
  );
  const questionSelector = (
    <Field label={t("questionFilter")}>
      <select
        className="measurement-report-select"
        aria-label={t("questionFilter")}
        value={activeQuestion}
        onChange={(event) => setQuestionFilter(event.target.value)}
      >
        <option value="">{t("allQuestions")}</option>
        {activeQuestion && !questions.includes(activeQuestion) && (
          <option value={activeQuestion}>{activeQuestion}</option>
        )}
        {questions.map((question) => (
          <option key={question} value={question}>
            {question}
          </option>
        ))}
      </select>
    </Field>
  );
  const reportDetails = (
    <details className="measurement-report-evidence measurement-report-details">
      <summary>{t("reportDetails")}</summary>
      {questions.length === 1 && questionSelector}
      {scopedReport && (
        <>
          <h3>
            {scopedReport.kind === "measurement_period"
              ? t("version", { revision: scopedReport.revision })
              : t(questionSet ? "questionSetPreview" : "preview")}
          </h3>
          <p>
            {scopedReport.kind === "measurement_period"
              ? t("immutable")
              : t("previewNote")}
          </p>
          {scopedReport.kind === "measurement_period" &&
            scopedReport.correction_of && (
              <p>{t("correction", { id: scopedReport.correction_of })}</p>
            )}
          <p>
            {t("window", {
              start: at(scopedReport.report_window_start_at),
              end: at(scopedReport.report_window_end_at),
            })}{" "}
            · {scopedReport.report_timezone}
          </p>
          <p>{t("asOf", { time: at(scopedReport.evidence_as_of) })}</p>
          <p>
            {t(activeQuestion ? "selectedQuestionScope" : "allQuestions")} ·{" "}
            {t("sampleTotal", { count: visibleSamples.length })} ·{" "}
            {t("answersAvailable", { count: available.length })} ·{" "}
            {t("answersUnavailable", { count: unavailable.length })}
          </p>
          <details>
            <summary>{t("originalResults")}</summary>
            <p>{t("wholeReportScope")}</p>
            <p>
              {t("planned", { count: scopedReport.coverage.planned })} ·{" "}
              {t("live", { count: scopedReport.coverage.observed_live })} ·{" "}
              {t("analysis", {
                count: scopedReport.coverage.grounded_saved_analysis,
              })}
            </p>
            <ul>
              {Object.entries(scopedReport.coverage.counts).map(
                ([key, count]) => (
                  <li key={key}>
                    {status(key)}: {count}
                  </li>
                ),
              )}
            </ul>
          </details>
        </>
      )}
      {history.data?.items.length ? (
        <Field label={t("historySelection")}>
          <select
            aria-label={t("historySelection")}
            className="measurement-report-select"
            value={selected ?? ""}
            onChange={(event) => setSelected(event.target.value || undefined)}
          >
            <option value="">
              {t(questionSet ? "questionSetPreview" : "preview")}
            </option>
            {history.data.items.filter(matchesScope).map((item) => (
              <option key={item.report_id} value={item.report_id}>
                {at(item.report_window_start_at, item.report_timezone)} —{" "}
                {at(item.report_window_end_at, item.report_timezone)} ·{" "}
                {t("view", { revision: item.revision })}
              </option>
            ))}
          </select>
        </Field>
      ) : null}
      {questionSet && (
        <details>
          <summary>{t("chooseWindow")}</summary>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              const startAt = Date.parse(start);
              const endAt = Date.parse(end);
              if (
                !Number.isFinite(startAt) ||
                !Number.isFinite(endAt) ||
                startAt >= endAt
              ) {
                setInvalidWindow(true);
                return;
              }
              setInvalidWindow(false);
              setSelected(undefined);
              setSaveState(undefined);
              saveIntent.current = undefined;
              setWindow({
                start_at: new Date(startAt).toISOString(),
                end_at: new Date(endAt).toISOString(),
              });
            }}
          >
            <Field label={t("windowStart")}>
              <Input
                type="datetime-local"
                value={start}
                onChange={(_, data) => setStart(data.value)}
                required
              />
            </Field>
            <Field label={t("windowEnd")}>
              <Input
                type="datetime-local"
                value={end}
                onChange={(_, data) => setEnd(data.value)}
                required
              />
            </Field>
            <Button type="submit">{t("applyWindow")}</Button>
            <Button
              type="button"
              onClick={() => {
                setWindow(undefined);
                setStart("");
                setEnd("");
                setSelected(undefined);
                setSaveState(undefined);
                setInvalidWindow(false);
                saveIntent.current = undefined;
              }}
            >
              {t("allHistory")}
            </Button>
            {invalidWindow && <p role="alert">{t("invalidWindow")}</p>}
          </form>
        </details>
      )}
      <details className="measurement-report-evidence">
        <summary>{t("history")}</summary>
        {history.isPending ? (
          <p>{t("loading")}</p>
        ) : history.isError ? (
          <p role="alert">{t("unavailable")}</p>
        ) : history.data.items.some((item) => !matchesScope(item)) ? (
          <p role="alert">
            {t(questionSet ? "questionSetScopeError" : "scopeError")}
          </p>
        ) : history.data.items.length ? (
          <ul>
            {history.data.items.map((item) => (
              <li key={item.report_id}>
                <Button onClick={() => setSelected(item.report_id)}>
                  {at(item.report_window_start_at, item.report_timezone)} —{" "}
                  {at(item.report_window_end_at, item.report_timezone)} ·{" "}
                  {item.report_timezone} ·{" "}
                  {t("view", { revision: item.revision })}
                </Button>
                {item.correction_of && (
                  <span>{t("correction", { id: item.correction_of })}</span>
                )}
              </li>
            ))}
          </ul>
        ) : (
          <p>{t("noHistory")}</p>
        )}
      </details>
    </details>
  );
  return (
    <section
      className="report-section measurement-period-report"
      aria-label={t(questionSet ? "questionSetTitle" : "title")}
    >
      {!embedded && (
        <>
          <h2>{t(questionSet ? "questionSetTitle" : "title")}</h2>
          <p>{t(questionSet ? "questionSetDescription" : "description")}</p>
        </>
      )}
      {reportActions}
      {showFocusSettings && (
        <MeasurementFocusPanel
          tenantId={tenantId}
          projectId={projectId}
          canWrite={Boolean(canWrite)}
          compact
        />
      )}
      {current.isPending ? (
        <p role="status">{t("loading")}</p>
      ) : current.isError ? (
        <p role="alert">{t("unavailable")}</p>
      ) : report && !matchesScope(report) ? (
        <p role="alert">
          {t(questionSet ? "questionSetScopeError" : "scopeError")}
        </p>
      ) : (
        report && (
          <>
            {questions.length > 1 && questionSelector}
            {selectedTarget && visibleSamples.length > 0 && (
              <>
                {earlier.length > 0 && (
                  <Field label={impactT("compare")}>
                    <select
                      aria-label={impactT("compare")}
                      className="measurement-report-select"
                      value={baseline.isEnabled ? baselineId : ""}
                      onChange={(event) =>
                        setComparison(event.target.value, selectedTarget)
                      }
                    >
                      <option value="">{impactT("choose")}</option>
                      {earlier.map((item) => (
                        <option key={item.report_id} value={item.report_id}>
                          {at(
                            item.report_window_start_at,
                            item.report_timezone,
                          )}{" "}
                          –{" "}
                          {at(item.report_window_end_at, item.report_timezone)}{" "}
                          · {item.revision}
                        </option>
                      ))}
                    </select>
                  </Field>
                )}
                {baseline.isEnabled && baseline.isPending && (
                  <p role="status">{impactT("loading")}</p>
                )}
                {baseline.isEnabled && baseline.isError && (
                  <p role="alert">{impactT("failed")}</p>
                )}
                <MeasurementImpact
                  samples={visibleSamples}
                  baselineNotes={(original, pairs) =>
                    scopedBaseline && (
                      <CorrectionComparison
                        tenantId={tenantId}
                        projectId={projectId}
                        reportId={scopedBaseline.report_id}
                        retestReportId={
                          report.kind === "measurement_period"
                            ? report.report_id
                            : undefined
                        }
                        canWrite={Boolean(canWrite)}
                        onAsk={(reference) =>
                          navigate(reportChatHref(reference))
                        }
                        at={at}
                        target={selectedTarget}
                        original={original}
                        pairs={pairs}
                      />
                    )
                  }
                  mentionActions={(sample, item) => (
                    <>
                      {canWrite && !saving && (
                        <Button
                          size="small"
                          appearance="subtle"
                          onClick={() => analyzeRecommendation(sample, item)}
                        >
                          {impactT("verifyQuote")}
                        </Button>
                      )}
                      {report.kind === "measurement_period" && (
                        <ReportCorrection
                          key={`${report.report_id}:${sample.target_id}:${item.description_quote}`}
                          tenantId={tenantId}
                          projectId={projectId}
                          reportId={report.report_id}
                          sample={sample}
                          item={item}
                          canWrite={Boolean(canWrite)}
                        />
                      )}
                    </>
                  )}
                  target={selectedTarget}
                  tracked={focusTargets}
                  baseline={scopedBaseline?.samples.filter(
                    (sample) =>
                      !activeQuestion ||
                      sample.conditions.question === activeQuestion,
                  )}
                  baselineOrganic={scopedBaseline?.search?.samples}
                  organic={report.search?.samples}
                  questionSource={questionSource}
                  intentOf={(sample) =>
                    measuredQuestion(sample.question_binding)?.intent
                  }
                  subjectsOf={(sample) =>
                    measuredQuestion(sample.question_binding)?.named_entities
                  }
                  followUp={(page) => (
                    <ReportPageAction
                      tenantId={tenantId}
                      projectId={projectId}
                      project={project.data}
                      url={page.url}
                      onAsk={
                        canWrite && !saving
                          ? (action) =>
                              analyzeRecommendation(
                                page.sample,
                                page.item,
                                page.url,
                                action,
                              )
                          : undefined
                      }
                    />
                  )}
                />
              </>
            )}
            <RecommendationPlatformComparison
              samples={platformRecommendations}
              focusTargets={focusTargets}
              selectedTarget={selectedTarget}
              onSelectTarget={(target) => setComparison(baselineId, target)}
              planWindow={{
                start: report.report_window_start_at,
                end: report.report_window_end_at,
              }}
              timezone={report.report_timezone}
            />
          </>
        )
      )}
      {!current.isPending && !current.isError && scopedReport && (
        <>
          <h3>{t("aiTitle")}</h3>
          {!scopedReport.samples.length && <p>{t("empty")}</p>}
          {available.map((sample) => (
            <Card
              className="report-panel measurement-report-sample"
              key={`${sample.target_id}/${sample.attempt_id ?? ""}`}
            >
              <details className="measurement-result-question">
                <summary>
                  <h4>{sample.conditions.question}</h4>
                </summary>
                <p className="report-muted">
                  {reportMeasurementTitle(sample.comparison_key)}
                </p>
              </details>
              {questionSource(sample)}
              {sample.question_binding?.purpose !== "frozen_evaluation" && (
                <ObservedQueries queries={sample.search_queries} />
              )}
              <p className="report-muted">
                {at(sample.observation?.observed_at ?? sample.scheduled_at)}
              </p>
              <SampleRecommendations
                sample={sample}
                focusTargets={focusTargets}
                onAnalyze={
                  canWrite
                    ? (item) => analyzeRecommendation(sample, item)
                    : undefined
                }
                analysisPending={saving}
              />
              <a href={recordHref(sample)}>{t("record")}</a>
              <details className="measurement-report-evidence">
                <summary>{t("answerEvidence")}</summary>
                {sample.observation?.provenance && sample.attempt_id ? (
                  <ReportSupplementaryMeasurements
                    embedded
                    timezone={scopedReport.report_timezone}
                    items={[
                      {
                        ...sample,
                        attempt_id: sample.attempt_id,
                        observation: sample.observation,
                      },
                    ]}
                  />
                ) : sample.observation ? (
                  <>
                    <p>
                      {t("observed", {
                        time: at(sample.observation.observed_at),
                      })}
                    </p>
                    <h5>{t("answer")}</h5>
                    <p
                      style={{
                        whiteSpace: "pre-wrap",
                        overflowWrap: "anywhere",
                      }}
                    >
                      {sample.observation.raw_answer}
                    </p>
                    <h5>{t("citations")}</h5>
                    <ul>
                      {sample.observation.citations.map((url, index) => {
                        const href = safeOriginalPublicUrl(url);
                        return (
                          <li key={index}>
                            {href ? (
                              <a
                                href={href}
                                target="_blank"
                                rel="noopener noreferrer"
                              >
                                {url}
                              </a>
                            ) : (
                              url
                            )}
                          </li>
                        );
                      })}
                    </ul>
                  </>
                ) : null}
                <details>
                  <summary>{t("originalReceipt")}</summary>
                  <p>
                    {t("original", {
                      status: status(sample.original_status),
                    })}
                  </p>
                  <p>{t("scheduled", { time: at(sample.scheduled_at) })}</p>
                </details>
                {!sample.observation?.provenance && (
                  <details>
                    <summary>
                      {t("recordDetails", { ns: "reportAnalysis" })}
                    </summary>
                    <dl className="report-metadata">
                      <dt>{t("comparison", { ns: "reportAnalysis" })}</dt>
                      <dd>{sample.comparison_key}</dd>
                      <dt>{t("target", { ns: "reportAnalysis" })}</dt>
                      <dd>{sample.target_id}</dd>
                      {sample.attempt_id && (
                        <>
                          <dt>{t("attempt", { ns: "reportAnalysis" })}</dt>
                          <dd>{sample.attempt_id}</dd>
                        </>
                      )}
                      <dt>{t("plan", { ns: "reportAnalysis" })}</dt>
                      <dd>{sample.plan_id}</dd>
                    </dl>
                  </details>
                )}
              </details>
            </Card>
          ))}
          {unavailable.length > 0 && (
            <details className="measurement-report-evidence">
              <summary>
                {t("unavailableDetails", { count: unavailable.length })}
              </summary>
              <ul className="measurement-report-unavailable">
                {unavailable.map((sample) => (
                  <li key={`${sample.target_id}/${sample.attempt_id ?? ""}`}>
                    <strong>{sample.conditions.question}</strong>
                    <p>
                      {reportMeasurementTitle(sample.comparison_key)} ·{" "}
                      {at(sample.scheduled_at)} ·{" "}
                      {status(sample.original_status)}
                    </p>
                    <details>
                      <summary>{t("originalReceipt")}</summary>
                      <p>
                        {t("original", {
                          status: status(sample.original_status),
                        })}
                      </p>
                      {sample.observation && (
                        <>
                          <h5>{t("citations")}</h5>
                          <ul>
                            {sample.observation.citations.map((url, index) => {
                              const href = safeOriginalPublicUrl(url);
                              return (
                                <li key={index}>
                                  {href ? (
                                    <a
                                      href={href}
                                      target="_blank"
                                      rel="noopener noreferrer"
                                    >
                                      {url}
                                    </a>
                                  ) : (
                                    url
                                  )}
                                </li>
                              );
                            })}
                          </ul>
                          <pre
                            style={{
                              whiteSpace: "pre-wrap",
                              overflowWrap: "anywhere",
                            }}
                          >
                            {JSON.stringify(sample.observation, null, 2)}
                          </pre>
                        </>
                      )}
                    </details>
                    <a href={recordHref(sample)}>{t("record")}</a>
                  </li>
                ))}
              </ul>
            </details>
          )}
          {recommendations.length > 0 && (
            <details className="measurement-report-evidence">
              <summary>
                {t("history", { ns: "recommendationPlatformComparison" })}
              </summary>
              <RecommendationTrend
                samples={recommendations}
                focusTargets={focusTargets}
                embedded
              />
            </details>
          )}
          <MeasurementReportSearchSection
            search={scopedReport.search}
            tenantId={tenantId}
            projectId={projectId}
            at={at}
          />
        </>
      )}
      {reportDetails}
    </section>
  );
}

/** Display persisted AI extraction only; never infer rankings from answer text. */
function SampleRecommendations({
  sample,
  focusTargets,
  onAnalyze,
  analysisPending,
}: {
  sample: MeasurementPeriodSample;
  focusTargets: readonly MeasurementTarget[];
  onAnalyze?: (item: RecommendationItem) => void;
  analysisPending?: boolean;
}) {
  const { t } = useTranslation("measurementReports");
  const items = decodeVerifiedRecommendations(sample.recommendations);
  if (items === null) return <p>{t("recommendationsPending")}</p>;
  return (
    <>
      {!items.length && <p>{t("recommendationsEmpty")}</p>}
      <RecommendationFocusComparison
        items={items}
        focusTargets={focusTargets}
        onAnalyze={onAnalyze}
        analysisPending={analysisPending}
        compact
      />
    </>
  );
}
