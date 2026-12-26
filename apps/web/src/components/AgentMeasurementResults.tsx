import { useEffect, useState } from "react";
import { Button, Spinner } from "@fluentui/react-components";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useAui } from "@memeloop/react-ui/chat";
import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import type { AgentConversationDetail, AgentMessage } from "../api/agent";
import { getMeasurementPlan } from "../api/channelJobs";
import { projectQueryKeys } from "../api/projects";
import { useAuth } from "../auth/AuthProvider";
import { queryScopeFor } from "../auth/types";
import {
  MeasurementOutcomeSummary,
  type SourceSelection,
} from "./MeasurementOutcomeSummary";
import "../i18n/agentMeasurementResults";
import "../i18n/measurementPlanChat";
import "./AgentMeasurementResults.css";

export type DiscussionSelection = SourceSelection | { planId: string };

interface MeasurementReference {
  plan_id: string;
  target_id: string;
}

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function SavedQuestionSets({
  tenantId,
  projectId,
  receipts,
}: {
  tenantId: string;
  projectId: string;
  receipts: unknown;
}) {
  const { t } = useTranslation("agentMeasurementResults");
  const client = useQueryClient();
  const { session } = useAuth();
  if (!Array.isArray(receipts)) return null;
  const path = `/app/${encodeURIComponent(tenantId)}/${encodeURIComponent(projectId)}/measurement`;
  const scope = [session?.user.id, session?.operator.id, tenantId, projectId];
  return receipts.map((receipt) => {
    if (
      !uuid.test(receipt?.question_set_id) ||
      !uuid.test(receipt.question_set_version_id)
    )
      return null;
    const {
      question_set_id: set,
      question_set_version_id: version,
      revision,
      optimization_count,
      evaluation_count,
    } = receipt;
    const query = new URLSearchParams({ set, version });
    function refreshSet() {
      void client.invalidateQueries({ queryKey: ["question-sets", ...scope] });
      void client.invalidateQueries({
        queryKey: ["standalone-measurements", ...scope, "versions", set],
      });
    }
    return (
      <section key={version} className="agent-saved-questions">
        <strong>
          {t("savedQuestions", {
            count: optimization_count + evaluation_count,
            revision,
          })}
        </strong>
        <Link to={`${path}?tab=sets&${query}`} onClick={refreshSet}>
          {t("viewQuestions")}
        </Link>
        <Link to={`${path}?tab=measure&${query}`} onClick={refreshSet}>
          {t("measureQuestions")}
        </Link>
      </section>
    );
  });
}

/** An ambiguous or out-of-conversation ID cannot establish ownership. */
function indexById<T extends { id: string; conversation_id: string }>(
  rows: readonly T[],
  conversationId: string,
) {
  const index = new Map<string, T | undefined>();
  for (const row of rows)
    index.set(
      row.id,
      row.conversation_id === conversationId && !index.has(row.id)
        ? row
        : undefined,
    );
  return index;
}

export function measurementReferencesByMessage(
  detail: AgentConversationDetail,
) {
  const { id } = detail.conversation;
  const messages = indexById(detail.messages, id);
  const result = new Map<string, MeasurementReference[]>();
  const owners = new Map<string, string>();
  function attach(message: AgentMessage, value: unknown) {
    if (!value || typeof value !== "object" || Array.isArray(value)) return;
    const { plan_id, target_id } = value as Record<string, unknown>;
    if (
      typeof plan_id !== "string" ||
      !uuid.test(plan_id) ||
      typeof target_id !== "string" ||
      !uuid.test(target_id)
    )
      return;
    const key = JSON.stringify([message.turn_id ?? message.id, plan_id]);
    const owner = owners.get(key) ?? message.id;
    owners.set(key, owner);
    const list = result.get(owner) ?? [];
    if (
      !list.some(
        (ref) => ref.plan_id === plan_id && ref.target_id === target_id,
      )
    )
      list.push({ plan_id, target_id });
    result.set(owner, list);
  }

  // An existing assistant card owns the plan even if its receipt also arrives.
  for (const message of [...detail.messages].sort(
    (a, b) => a.sequence - b.sequence,
  )) {
    if (
      messages.get(message.id) !== message ||
      message.role !== "assistant" ||
      !message.metadata ||
      typeof message.metadata !== "object" ||
      Array.isArray(message.metadata)
    )
      continue;
    const references = (message.metadata as Record<string, unknown>)
      .measurement_plans;
    if (!Array.isArray(references)) continue;
    for (const value of references) attach(message, value);
  }

  const receipts = detail.measurement_receipts;
  if (!Array.isArray(receipts) || !receipts.length) return result;
  const runs = indexById(detail.runs, id);
  const turns = indexById(detail.turns, id);
  for (const receipt of receipts) {
    const run = runs.get(receipt?.run_id);
    const turn = run && turns.get(run.turn_id);
    if (!turn || (turn.run_id != null && turn.run_id !== receipt.run_id))
      continue;
    const root = messages.get(turn.root_message_id);
    if (root?.role === "user" && root.turn_id === turn.id)
      attach(root, receipt);
  }
  return result;
}

function MeasurementResult({
  tenantId,
  projectId,
  planId,
  targetIds,
  onFocus,
  onSelectSource,
}: {
  tenantId: string;
  projectId: string;
  planId: string;
  targetIds: readonly string[];
  onFocus: () => void;
  onSelectSource?: (selection: DiscussionSelection) => void;
}) {
  const { session } = useAuth();
  const { t } = useTranslation("agentMeasurementResults");
  const { t: planT } = useTranslation("measurementPlanChat");
  const aui = useAui();
  const [preserved, setPreserved] = useState(false);
  const plan = useQuery({
    queryKey: [
      "agent-measurement-plan",
      session?.user.id,
      session?.operator.id,
      tenantId,
      projectId,
      planId,
    ],
    queryFn: () => getMeasurementPlan(tenantId, projectId, planId),
    enabled: Boolean(session),
    retry: false,
    refetchOnMount: "always",
  });
  const targets = plan.data?.targets.filter((target) =>
    targetIds.includes(target.target_id),
  );
  function discuss(selection?: SourceSelection) {
    const composer = aui.thread.composer();
    const { text } = composer.getState();
    const custom = !["", planT("request"), planT("source")].includes(text);
    onSelectSource?.(selection ?? { planId });
    if (!custom) composer.setText(planT(selection ? "source" : "request"));
    setPreserved(custom);
    onFocus();
  }
  return (
    <section className="agent-measurement-result" aria-label={t("title")}>
      {plan.isPending ? (
        <Spinner size="tiny" label={t("loading")} />
      ) : !plan.data || !targets?.length ? (
        <div role="alert">
          <p>{t("unavailable")}</p>
          <Button onClick={() => void plan.refetch()}>{t("retry")}</Button>
        </div>
      ) : (
        <>
          {plan.isError && (
            <div role="alert">
              <p>{t("updateFailed")}</p>
              <Button onClick={() => void plan.refetch()}>{t("retry")}</Button>
            </div>
          )}
          <MeasurementOutcomeSummary
            tenantId={tenantId}
            projectId={projectId}
            plan={{ ...plan.data, targets }}
            onSelectSource={discuss}
            discussionAction={
              <Button appearance="primary" onClick={() => discuss()}>
                {t("discuss")}
              </Button>
            }
          />
          {preserved && <p role="status">{t("preserved")}</p>}
        </>
      )}
    </section>
  );
}

export function AgentMeasurementResults({
  tenantId,
  projectId,
  references,
  onFocus,
  onSelectSource,
}: {
  tenantId: string;
  projectId: string;
  references: readonly MeasurementReference[];
  onFocus: () => void;
  onSelectSource?: (selection: DiscussionSelection) => void;
}) {
  const { session } = useAuth();
  const client = useQueryClient();
  const referenceKey = JSON.stringify(references);
  useEffect(() => {
    if (!session || !references.length) return;
    void client.invalidateQueries({
      queryKey: projectQueryKeys.detail(
        queryScopeFor(session, tenantId, projectId),
      ),
    });
  }, [client, session, tenantId, projectId, referenceKey]);
  const plans = new Map<string, string[]>();
  for (const reference of references) {
    const targets = plans.get(reference.plan_id) ?? [];
    if (!targets.includes(reference.target_id))
      targets.push(reference.target_id);
    plans.set(reference.plan_id, targets);
  }
  return (
    <div className="agent-measurement-results">
      {[...plans].map(([planId, targetIds]) => (
        <MeasurementResult
          key={JSON.stringify([
            session?.user.id,
            session?.operator.id,
            tenantId,
            projectId,
            planId,
          ])}
          {...{
            tenantId,
            projectId,
            planId,
            targetIds,
            onFocus,
            onSelectSource,
          }}
        />
      ))}
    </div>
  );
}
