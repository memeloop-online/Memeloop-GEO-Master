import { useTranslation } from "react-i18next";
import { useState } from "react";
import { Button } from "@fluentui/react-components";
import type { MeasurementPeriodSample } from "../api/measurementReports";
import type { MeasurementTarget } from "../api/projects";
import "../i18n/measurementOutcome";
import { trackedShare, type AnswerExcerpt } from "./trackedShare";

const tones = ["positive", "mixed", "negative", "neutral", "unknown"] as const;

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
      {now.rows.map(
        ({ target, picks, mentions, tones: counts, examples }, i) => (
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
            {mentions > 0 && (
              <div className="tracked-tones">
                <small>{t("tones", { count: mentions })}</small>
                {tones.map((tone) =>
                  counts[tone] ? (
                    <span key={tone}>
                      {t(`tone.${tone}`)} {counts[tone]}
                    </span>
                  ) : null,
                )}
              </div>
            )}
            {examples.length > 0 && (
              <Excerpts
                name={target.name}
                examples={examples}
                active={target.name === active.name}
              />
            )}
          </div>
        ),
      )}
      {group && <small>{t("shareBasis")}</small>}
      <small>{t("mentionBasis")}</small>
    </section>
  );
}

function Excerpts({
  name,
  examples,
  active,
}: {
  name: string;
  examples: AnswerExcerpt[];
  active: boolean;
}) {
  const { t } = useTranslation("measurementImpact");
  const { t: outcome } = useTranslation("measurementOutcome");
  const [limit, setLimit] = useState(0);
  const priority = ({ covered, tone }: AnswerExcerpt) =>
    !covered ? 2 : tone === "negative" || tone === "mixed" ? 0 : 1;
  const ordered = [...examples].sort((a, b) => priority(a) - priority(b));
  const excerpt = (
    { items, sample, covered, tone }: AnswerExcerpt,
    index: number,
  ) => (
    <article key={index}>
      <strong>{sample.conditions.question}</strong>
      <small>
        {sample.conditions.model} ·{" "}
        {outcome(tone === "unknown" ? "stanceUnknown" : `stance_${tone}`)}
        {!covered && ` · ${t("excerptOnly")}`}
      </small>
      {items.map((item, i) => (
        <blockquote key={i}>
          {items.length > 1 && (
            <small>{t(`tone.${item.stance ?? "unknown"}`)} · </small>
          )}
          {item.description_quote}
        </blockquote>
      ))}
    </article>
  );
  return (
    <>
      {active && !limit && (
        <div className="tracked-preview">{excerpt(ordered[0], 0)}</div>
      )}
      <details onToggle={(event) => setLimit(event.currentTarget.open ? 5 : 0)}>
        <summary>{t("quotes", { name, count: examples.length })}</summary>
        {ordered.slice(0, limit).map(excerpt)}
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
    </>
  );
}
