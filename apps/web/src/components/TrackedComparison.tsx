import { useTranslation } from "react-i18next";
import { useState } from "react";
import { Button } from "@fluentui/react-components";
import type { MeasurementPeriodSample } from "../api/measurementReports";
import type { MeasurementTarget } from "../api/projects";
import "../i18n/measurementOutcome";
import { trackedShare } from "./trackedShare";

export function TrackedComparison({
  targets,
  samples,
  baseline,
  active,
}: {
  targets: readonly MeasurementTarget[];
  samples: MeasurementPeriodSample[];
  baseline?: MeasurementPeriodSample[];
  active: MeasurementTarget;
}) {
  const { t, i18n } = useTranslation("measurementImpact");
  const now = trackedShare(targets, samples, baseline);
  const then = baseline && trackedShare(targets, baseline, samples);
  const group = targets.length > 1;
  if (!group && !now.complete && !now.rows.some((r) => r.examples.length))
    return null;
  const percent = new Intl.NumberFormat(i18n.language, {
    style: "percent",
    maximumFractionDigits: 1,
  });
  const rate = (value: number, denominator: number) =>
    denominator
      ? `${percent.format(value / denominator)} (${value}/${denominator})`
      : "—";
  function score(i: number, metric: "mentions" | "picks" | "share") {
    const render = (period: typeof now) => {
      const row = period.rows[i];
      if (metric === "mentions") return rate(row.mentions, period.complete);
      return rate(
        row.picks,
        metric === "share" ? period.total : period.answers,
      );
    };
    return (
      <>
        {then && <span>{render(then)} → </span>}
        {render(now)}
      </>
    );
  }
  return (
    <section className="tracked-comparison">
      <h4>{t(group ? "peers" : "mentions")}</h4>
      {now.rows.map(({ target, picks }, i) => (
        <div
          key={target.name}
          className="tracked-row"
          data-active={target.name === active.name}
        >
          {group && (
            <div className="impact-line">
              <strong>{target.name}</strong>
              <span>
                {t("share")} {score(i, "share")}
              </span>
            </div>
          )}
          {group && now.total > 0 && (
            <div className="tracked-bar" aria-hidden="true">
              <div style={{ width: `${(picks / now.total) * 100}%` }} />
            </div>
          )}
          <div className="impact-line">
            {group && (
              <small>
                {t("recommended")} {score(i, "picks")}
              </small>
            )}
            <small>
              {t("mentionRate")} {score(i, "mentions")}
            </small>
          </div>
        </div>
      ))}
      {group && <small>{t("shareBasis")}</small>}
      <small>{t("mentionBasis")}</small>
      {now.rows.map(
        (row) =>
          row.examples.length > 0 && (
            <Excerpts key={row.target.name} {...row} />
          ),
      )}
    </section>
  );
}

function Excerpts({
  target,
  examples,
}: ReturnType<typeof trackedShare>["rows"][number]) {
  const { t } = useTranslation("measurementImpact");
  const { t: outcome } = useTranslation("measurementOutcome");
  const [limit, setLimit] = useState(0);
  return (
    <details onToggle={(event) => setLimit(event.currentTarget.open ? 5 : 0)}>
      <summary>
        {t("quotes", { name: target.name, count: examples.length })}
      </summary>
      {examples.slice(0, limit).map(({ item, sample, covered }, index) => (
        <article key={index}>
          <strong>{sample.conditions.question}</strong>
          <small>
            {sample.conditions.model} ·{" "}
            {outcome(item.stance ? `stance_${item.stance}` : "stanceUnknown")}
            {!covered && ` · ${t("excerptOnly")}`}
          </small>
          <blockquote>{item.description_quote}</blockquote>
        </article>
      ))}
      {limit > 0 && limit < examples.length && (
        <Button
          size="small"
          appearance="subtle"
          onClick={() => setLimit(limit + 5)}
        >
          {t("moreQuotes")}
        </Button>
      )}
    </details>
  );
}
