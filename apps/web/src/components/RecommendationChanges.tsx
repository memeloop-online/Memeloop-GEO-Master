import { useState } from "react";
import { Button } from "@fluentui/react-components";
import { useTranslation } from "react-i18next";
import type { compareMeasurements } from "./impactMetrics";

export function RecommendationChanges({
  comparison,
  simulation,
}: {
  comparison: ReturnType<typeof compareMeasurements>;
  simulation: boolean;
}) {
  const { t } = useTranslation("measurementImpact");
  const [limit, setLimit] = useState(0);
  const { changes, gained, lost, pairs, evaluationPairs } = comparison;
  if (!changes.size) return null;
  return (
    <details
      className="recommendation-changes"
      onToggle={(event) => setLimit(event.currentTarget.open ? 5 : 0)}
    >
      <summary>
        {t("pickChanges", { gained, lost })}
        {evaluationPairs > 0 && (
          <small>
            {" · "}
            {t("pickScope", {
              regular: pairs.length - evaluationPairs,
              evaluation: evaluationPairs,
            })}
          </small>
        )}
      </summary>
      {[...changes].slice(0, limit).map(([key, rows]) => (
        <article key={key}>
          <strong>{rows[0].sample.conditions.question}</strong>
          {rows.map(({ sample, item, change }) => (
            <blockquote key={`${sample.plan_id}/${sample.target_id}`}>
              <small>
                {!simulation && `${sample.conditions.provider} · `}
                {sample.conditions.model} ·{" "}
                {!simulation &&
                  `${t("pickSample", { market: sample.conditions.market, number: sample.conditions.sample_ordinal })} · `}
                {t(change === "lost" ? "pickLost" : "pickGained")}
              </small>
              <br />
              {item.evidence_quote}
            </blockquote>
          ))}
        </article>
      ))}
      {limit > 0 && limit < changes.size && (
        <Button size="small" onClick={() => setLimit(limit + 5)}>
          {t("moreQuestions")}
        </Button>
      )}
    </details>
  );
}
