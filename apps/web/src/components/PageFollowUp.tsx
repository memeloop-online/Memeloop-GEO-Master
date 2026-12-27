import { Button } from "@fluentui/react-components";
import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import "../i18n/measurementImpact";
import "../i18n/measurementReportChat";

const actions = ["inspect", "owned", "listing", "editor", "community"] as const;
export type PageAction = (typeof actions)[number];

export function PageFollowUp({
  suggested = "inspect",
  status,
  onAsk,
  onEdit,
}: {
  suggested?: PageAction;
  status?: ReactNode;
  onAsk?: (action: PageAction) => void;
  onEdit?: (page: "owned" | "listing") => void;
}) {
  const { t } = useTranslation("measurementImpact");
  const [choice, setChoice] = useState<PageAction>();
  const action = choice ?? suggested;
  return (
    <div className="page-follow-up">
      <div className="impact-line">
        <label>
          {t("followUp")}{" "}
          <select
            value={action}
            onChange={(event) => setChoice(event.target.value as PageAction)}
          >
            {actions.map((key) => (
              <option key={key} value={key}>
                {t(`method.${key}`)}
              </option>
            ))}
          </select>
        </label>
        {status && <small>{status}</small>}
      </div>
      <p>{t(`action.${action}`)}</p>
      {onAsk && (
        <Button size="small" onClick={() => onAsk(action)}>
          {t("analyze")}
        </Button>
      )}
      {onEdit && (action === "owned" || action === "listing") && (
        <Button size="small" onClick={() => onEdit(action)}>
          {t(`edit.${action}`)}
        </Button>
      )}
      {onEdit && action !== "owned" && action !== "listing" && (
        <details>
          <summary>{t("sampleQuestion")}</summary>
          <p>{t(`measurementReportChat:followUp.${action}`)}</p>
        </details>
      )}
    </div>
  );
}
