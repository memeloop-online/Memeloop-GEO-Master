import { useRef, type ReactNode } from "react";
import { Button } from "@fluentui/react-components";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import {
  createMeasurementPlan,
  getMeasurementOptions,
  type ChannelTargetInput,
  type StandaloneMeasurementPlan,
  type StandaloneMeasurementRequest,
} from "../api/channelJobs";
import { useAuth } from "../auth/AuthProvider";

type Question = Extract<ChannelTargetInput, { kind: "measure" }>;

function retestRequest(input: Question): StandaloneMeasurementRequest {
  const common = {
    account_id: input.account_id,
    provider: input.provider,
    model: input.model,
    surface: input.surface,
    search_mode: input.search_mode,
    protocol_version: input.protocol_version,
    sample_ordinal: input.sample_ordinal,
    scheduled_at: new Date().toISOString(),
  };
  const plan = {
    idempotency_key: crypto.randomUUID(),
    title: Array.from(input.question).slice(0, 50).join(""),
  };
  if (input.question_binding)
    return {
      ...plan,
      measurements: [],
      bound_measurements: [
        { ...common, question: input.question_binding.reference },
      ],
    };
  return {
    ...plan,
    measurements: [
      {
        ...common,
        question: input.question,
        question_set_version: input.question_set_version,
        market: input.market,
        language: input.language,
      },
    ],
  };
}

export function RetestQuestion({
  tenantId,
  projectId,
  targetId,
  input,
  children,
}: {
  tenantId: string;
  projectId: string;
  targetId: string;
  input: Question;
  children: (plan: StandaloneMeasurementPlan) => ReactNode;
}) {
  const { t } = useTranslation("measurementOutcome");
  const { session } = useAuth();
  const client = useQueryClient();
  const request = useRef<StandaloneMeasurementRequest | null>(null);
  const mutationKey = ["retest", tenantId, projectId, targetId];
  const retest = useMutation({
    mutationKey,
    mutationFn: async () => {
      if (!request.current) {
        const { models } = await getMeasurementOptions(
          tenantId,
          projectId,
          input.account_id,
        );
        if (!models.some(({ id }) => id === input.model)) return null;
        request.current = retestRequest(input);
      }
      return createMeasurementPlan(tenantId, projectId, request.current);
    },
    onSuccess: (plan) => {
      if (!plan) return;
      const scope = [
        "standalone-measurements",
        session?.user.id,
        session?.operator.id,
        tenantId,
        projectId,
      ];
      client.setQueryData([...scope, "detail", plan.plan_id], plan);
      void client.invalidateQueries({ queryKey: [...scope, "list"] });
    },
  });
  if (retest.data) {
    const ref = input.question_binding?.reference;
    const query = new URLSearchParams({
      tab: "records",
      record: retest.data.plan_id,
      ...(ref
        ? { set: ref.question_set_id, version: ref.question_set_version_id }
        : { folder: "temporary" }),
    });
    return (
      <section className="measurement-outcome-column">
        <div className="measurement-outcome-heading">
          <h4>{t("retestResult")}</h4>
          <Link to={`/app/${tenantId}/${projectId}/measurement?${query}`}>
            {t("openRetest")}
          </Link>
        </div>
        {children(retest.data)}
        <h4>{t("previousAnswer")}</h4>
      </section>
    );
  }
  return (
    <div className="measurement-outcome-conditions">
      <Button
        size="small"
        disabled={retest.isPending}
        onClick={() => {
          if (!client.isMutating({ mutationKey })) retest.mutate();
        }}
      >
        {t(retest.isPending ? "retesting" : "retest")}
      </Button>
      {retest.data === null && (
        <span role="status">
          {t("modelUnavailable", { model: input.model })}
        </span>
      )}
      {retest.isError && <span role="alert">{t("retestFailed")}</span>}
    </div>
  );
}
