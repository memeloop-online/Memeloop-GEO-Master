import { useEffect, useRef } from "react";
import { useAui } from "@memeloop/react-ui/chat";
import { useTranslation } from "react-i18next";
import type { MeasurementReportReference } from "../api/agent";
import type { MentionItem } from "../api/mentions";
import type { PageAction } from "./PageFollowUp";
import "../i18n/measurementReportChat";
import "../i18n/measurementOutcome";

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function measurementReportReference(
  search: string,
): MeasurementReportReference | undefined {
  const params = new URLSearchParams(search);
  const report = params.get("measurementReport");
  const target = params.get("measurementQuestionTarget");
  if (!report || !uuid.test(report) || params.has("measurementPlan")) return;
  if (target !== null && !uuid.test(target)) return;
  const correction = params.get("measurementCorrection");
  const attempt = params.get("measurementAttempt");
  const kind = params.get("measurementRecommendationKind");
  const order = params.get("measurementRecommendationOrder");
  const index = params.get("measurementCitationIndex");
  const hasRecommendation = [attempt, kind, order, index].some(
    (value) => value !== null,
  );
  if (correction !== null) {
    if (
      !target ||
      hasRecommendation ||
      !/^[0-9a-f]{64}$/.test(correction) ||
      [
        "measurementReport",
        "measurementQuestionTarget",
        "measurementCorrection",
      ].some((key) => params.getAll(key).length !== 1)
    )
      return;
    return {
      report_id: report,
      question_target_id: target,
      correction_id: correction,
    };
  }
  const reference: MeasurementReportReference = { report_id: report };
  if (target) reference.question_target_id = target;
  if (!hasRecommendation) return reference;
  if (
    !target ||
    !attempt ||
    (attempt !== "none" && !uuid.test(attempt)) ||
    !kind ||
    !["product", "restaurant", "brand", "service", "other"].includes(kind) ||
    !order ||
    !/^[1-9]\d*$/.test(order) ||
    !Number.isSafeInteger(Number(order)) ||
    (index !== null &&
      (!/^\d+$/.test(index) || !Number.isSafeInteger(Number(index))))
  )
    return;
  reference.recommendation = {
    attempt_id: attempt === "none" ? null : attempt,
    kind: kind as NonNullable<
      MeasurementReportReference["recommendation"]
    >["kind"],
    mention_order: Number(order),
    ...(index !== null && { citation_index: Number(index) }),
  };
  return reference;
}

export function reportSelection(report: MeasurementReportReference) {
  if (report.correction_id) return "assessment";
  if (report.recommendation?.citation_index !== undefined) return "page";
  if (report.recommendation) return "recommendation";
  return report.question_target_id ? "question" : "report";
}

export function MeasurementReportDraftBridge({
  report,
  focus,
  action,
  verifyMention,
}: {
  report: MeasurementReportReference;
  focus?: string;
  action?: PageAction;
  verifyMention?: Pick<MentionItem, "name" | "kind" | "description_quote">;
}) {
  const aui = useAui();
  const { t } = useTranslation("measurementReportChat");
  const { t: outcome } = useTranslation("measurementOutcome");
  const applied = useRef(false);
  useEffect(() => {
    if (applied.current) return;
    applied.current = true;
    if (aui.composer.getState().text !== "") return;
    const selection = reportSelection(report);
    const draft =
      selection === "question" && verifyMention
        ? t("verify", {
            kind: outcome(`kind_${verifyMention.kind}`),
            name: verifyMention.name,
            quote: JSON.stringify(verifyMention.description_quote),
          })
        : (focus ? t("focus", { name: focus }) : "") +
          (selection === "page" && action
            ? t(`followUp.${action}`)
            : t(`draft.${selection}`));
    aui.composer.setText(draft);
    return () => {
      if (aui.composer.getState().text === draft) {
        aui.composer.setText("");
        applied.current = false;
      }
    };
  }, [aui, focus, action, verifyMention, report, t, outcome]);
  return null;
}
