import { useQueries } from "@tanstack/react-query";
import type { MeasurementPeriodSample } from "../api/measurementReports";
import { getQuestionSetVersion, type QuestionRevision } from "../api/questions";
import { useAuth } from "../auth/AuthProvider";

type Binding = MeasurementPeriodSample["question_binding"];
const versionKey = (set: string, version: string) =>
  JSON.stringify([set, version]);

/** A saved answer belongs to a specific question revision, even after edits. */
export function useMeasuredQuestions(
  tenantId: string,
  projectId: string,
  bindings: Binding[],
) {
  const { session } = useAuth();
  const versions = new Map<string, NonNullable<Binding>["reference"]>();
  for (const binding of bindings) {
    if (binding?.purpose !== "optimization") continue;
    const ref = binding.reference;
    versions.set(
      versionKey(ref.question_set_id, ref.question_set_version_id),
      ref,
    );
  }
  const results = useQueries({
    queries: Array.from(versions.values(), (ref) => {
      const { question_set_id: set, question_set_version_id: version } = ref;
      return {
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
        queryFn: () => getQuestionSetVersion(tenantId, projectId, set, version),
        enabled: Boolean(session),
        staleTime: Infinity,
        retry: false,
      };
    }),
  });
  const byVersion = new Map<string, Map<string, QuestionRevision>>();
  for (const { data } of results) {
    if (data)
      byVersion.set(
        versionKey(data.question_set_id, data.id),
        new Map(data.questions.map((question) => [question.id, question])),
      );
  }
  return (binding: Binding) => {
    if (binding?.purpose !== "optimization") return;
    const ref = binding.reference;
    const question = byVersion
      .get(versionKey(ref.question_set_id, ref.question_set_version_id))
      ?.get(ref.question_revision_id);
    return question?.question_id === ref.question_id ? question : undefined;
  };
}
