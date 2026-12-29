import { useTranslation } from "react-i18next";
import { compareMeasurements } from "../components/impactMetrics";
import type { runExperiment } from "./experiment";

export function PageComparison({
  result: { before, after, controls, target },
}: {
  result: ReturnType<typeof runExperiment>;
}) {
  const { t } = useTranslation("lab");
  if (!controls || !after) return null;
  const variants = { ...controls, together: after };
  const { left, excludedAfter } = compareMeasurements(before, after, target);
  return (
    <section className="lab-variants" aria-label={t("comparePages")}>
      <strong>{t("comparePages")}</strong>
      <p>
        {t("controlBaseline", { picked: left.recommended, total: left.valid })}
        {excludedAfter > 0 && t("excluded", { n: excludedAfter })}
      </p>
      {(["owned", "listing", "together"] as const).map((page) => {
        const { right, changes } = compareMeasurements(
          before,
          variants[page],
          target,
        );
        const label = (
          <span className="lab-variant">
            <span>
              {t(
                page === "owned"
                  ? "onlyOwned"
                  : page === "listing"
                    ? "onlyListing"
                    : "together",
              )}
            </span>
            <b>
              {right.recommended}/{right.valid}
            </b>
          </span>
        );
        return changes.size ? (
          <details key={page}>
            <summary>{label}</summary>
            <ul>
              {Array.from(changes.values())
                .flat()
                .map(({ sample, item, change }) => (
                  <li key={sample.target_id}>
                    <strong>
                      {t(change)} · {sample.conditions.model}
                    </strong>
                    <p>{sample.conditions.question}</p>
                    <small>
                      {t(change === "gained" ? "variant" : "before")}
                      {item.rank !== null &&
                        ` · ${t("rank", { rank: item.rank })}`}
                    </small>
                    {item.evidence_quote && <p>{item.evidence_quote}</p>}
                    {item.citation_urls.length > 0 && (
                      <small>
                        {t("cited", { urls: item.citation_urls.join(" · ") })}
                      </small>
                    )}
                  </li>
                ))}
            </ul>
          </details>
        ) : (
          <div key={page}>{label}</div>
        );
      })}
    </section>
  );
}
