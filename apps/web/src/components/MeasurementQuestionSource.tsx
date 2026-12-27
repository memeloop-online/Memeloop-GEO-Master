import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import type { MeasurementPeriodSample } from "../api/measurementReports";
import { getQuestionSetVersion } from "../api/questions";
import { useAuth } from "../auth/AuthProvider";
import { sourceLabelKey } from "../pages/measurementMessages";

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
  const { session } = useAuth();
  const { t } = useTranslation("measurement");
  const ref =
    binding?.purpose === "optimization" ? binding.reference : undefined;
  const set = ref?.question_set_id;
  const version = ref?.question_set_version_id;
  const { data } = useQuery({
    queryKey: [
      "question-sets",
      session?.user.id,
      session?.operator.id,
      tenantId,
      projectId,
      "version",
      set,
      version,
    ],
    queryFn: () => getQuestionSetVersion(tenantId, projectId, set!, version!),
    enabled: Boolean(active && session && ref),
    staleTime: Infinity,
    retry: false,
  });
  const question =
    ref &&
    data?.questions.find(
      (item) =>
        item.id === ref.question_revision_id &&
        item.question_id === ref.question_id,
    );
  return question ? (
    <span>{t(sourceLabelKey(question.source.kind))}</span>
  ) : null;
}
