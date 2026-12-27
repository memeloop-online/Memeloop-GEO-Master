import { useTranslation } from "react-i18next";
import type { MeasurementPeriodSample } from "../api/measurementReports";
import { sourceLabelKey } from "../pages/measurementMessages";
import { useMeasuredQuestions } from "./useMeasuredQuestions";

export function MeasurementQuestionSource({
  tenantId,
  projectId,
  binding,
  active = true,
}: {
  tenantId: string;
  projectId: string;
  binding?: MeasurementPeriodSample["question_binding"];
  active?: boolean;
}) {
  const { t } = useTranslation("measurement");
  const lookup = useMeasuredQuestions(
    tenantId,
    projectId,
    active ? [binding] : [],
  );
  const question = lookup(binding);
  return question ? (
    <span>{t(sourceLabelKey(question.source.kind))}</span>
  ) : null;
}
