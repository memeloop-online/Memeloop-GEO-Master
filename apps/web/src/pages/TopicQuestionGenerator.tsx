import { useRef, useState } from "react";
import {
  Button,
  Card,
  Field,
  Input,
  MessageBar,
  MessageBarBody,
} from "@fluentui/react-components";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";
import { createAgentConversation, postAgentMessage } from "../api/agent";
import { createIdempotencyKey } from "../api/client";
import { useProjectQuery } from "../api/projects";
import "../i18n";
import "./topicQuestionMessages";
import "./measurementMessages";

interface PendingPrediction {
  tenantId: string;
  projectId: string;
  topic: string;
  market: string;
  language: string;
  conversationKey: string;
  messageKey: string;
  content: string;
  conversationId?: string;
}

export function TopicQuestionGenerator({
  tenantId,
  projectId,
  canWrite,
}: {
  tenantId: string;
  projectId: string;
  canWrite: boolean;
}) {
  const { t } = useTranslation("topicQuestions");
  const { t: measureT } = useTranslation("measurement");
  const navigate = useNavigate();
  const project = useProjectQuery(tenantId, projectId);
  const [topic, setTopic] = useState("");
  const [market, setMarket] = useState("");
  const [language, setLanguage] = useState("");
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<PendingPrediction>();
  const inFlight = useRef(false);
  const defaultMarket =
    project.data?.settings.market?.trim() || t("projectDefault");
  const defaultLanguage =
    project.data?.settings.language?.trim() || t("projectDefault");
  const retry =
    failed?.tenantId === tenantId &&
    failed.projectId === projectId &&
    failed.topic === topic.trim() &&
    failed.market === market.trim() &&
    failed.language === language.trim();

  async function submit() {
    if (!canWrite || !topic.trim() || inFlight.current) return;
    const request: PendingPrediction = retry
      ? { ...failed }
      : {
          tenantId,
          projectId,
          topic: topic.trim(),
          market: market.trim(),
          language: language.trim(),
          conversationKey: createIdempotencyKey(),
          messageKey: createIdempotencyKey(),
          content: t("task", {
            topic: topic.trim(),
            market: market.trim() || defaultMarket,
            language: language.trim() || defaultLanguage,
          }),
        };
    inFlight.current = true;
    setBusy(true);
    setFailed(undefined);
    try {
      if (!request.conversationId) {
        const conversation = await createAgentConversation(
          tenantId,
          projectId,
          {},
          request.conversationKey,
        );
        request.conversationId = conversation.id;
      }
      await postAgentMessage(
        tenantId,
        projectId,
        request.conversationId,
        { content: request.content },
        request.messageKey,
      );
      navigate(
        `/app/${encodeURIComponent(tenantId)}/${encodeURIComponent(projectId)}/chat/${encodeURIComponent(request.conversationId)}`,
      );
    } catch {
      setFailed(request);
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  return (
    <Card aria-label={t("title")}>
      <h2>{t("title")}</h2>
      <p>{t("description")}</p>
      {canWrite ? (
        <>
          <Field label={t("topic")}>
            <Input
              value={topic}
              placeholder={t("placeholder")}
              maxLength={400}
              disabled={busy}
              onChange={(_, data) => setTopic(data.value)}
            />
          </Field>
          <details>
            <summary>{measureT("optionalRegion")}</summary>
            <Field label={t("market")}>
              <Input
                value={market}
                placeholder={defaultMarket}
                maxLength={80}
                disabled={busy}
                onChange={(_, data) => setMarket(data.value)}
              />
            </Field>
            <Field label={t("language")}>
              <Input
                value={language}
                placeholder={defaultLanguage}
                maxLength={80}
                disabled={busy}
                onChange={(_, data) => setLanguage(data.value)}
              />
            </Field>
          </details>
          <Button
            appearance="primary"
            disabled={!topic.trim() || busy}
            onClick={() => void submit()}
          >
            {busy ? t("submitting") : retry ? t("retry") : t("submit")}
          </Button>
          {retry && (
            <MessageBar intent="warning">
              <MessageBarBody>{t("error")}</MessageBarBody>
            </MessageBar>
          )}
        </>
      ) : (
        <p role="status">{t("noAccess")}</p>
      )}
    </Card>
  );
}
