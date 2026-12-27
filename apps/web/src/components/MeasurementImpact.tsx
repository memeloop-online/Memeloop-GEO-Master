import { useRef, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { MeasurementTarget } from "../api/projects";
import type {
  MeasurementPeriodSample,
  MeasurementPeriodSearchSample,
} from "../api/measurementReports";
import {
  citationGaps,
  compareMeasurements,
  visibility,
  type Opportunity,
} from "./impactMetrics";
import "../i18n/measurementImpact";
import { TrackedComparison } from "./TrackedComparison";
import { citationCoverage } from "./citationCoverage";
import { CitationChanges } from "./CitationChanges";
import { RecommendationChanges } from "./RecommendationChanges";
import { SearchEvidence } from "./SearchEvidence";
import { searchComparison } from "./searchComparison";
import "./MeasurementImpact.css";

export function MeasurementImpact({
  samples,
  baseline,
  target,
  tracked = [target],
  followUp,
  organic,
  baselineOrganic,
  simulation = false,
}: {
  samples: MeasurementPeriodSample[];
  baseline?: MeasurementPeriodSample[];
  target: MeasurementTarget;
  tracked?: readonly MeasurementTarget[];
  followUp?: (page: Opportunity) => ReactNode;
  organic?: MeasurementPeriodSearchSample[];
  baselineOrganic?: MeasurementPeriodSearchSample[];
  simulation?: boolean;
}) {
  const { t, i18n } = useTranslation("measurementImpact");
  const nextPage = useRef<HTMLElement>(null);
  const comparison = baseline && compareMeasurements(baseline, samples, target);
  const current = comparison?.right ?? visibility(samples, target);
  const previous = comparison?.left;
  const percent = new Intl.NumberFormat(i18n.language, {
    style: "percent",
    maximumFractionDigits: 1,
  });
  const points = new Intl.NumberFormat(i18n.language, {
    maximumFractionDigits: 1,
    signDisplay: "exceptZero",
  });
  const currentSamples = comparison
    ? comparison.pairs.map((pair) => pair.current)
    : samples;
  const gaps = citationGaps(currentSamples, target);
  const rate = (value: number, count: number) =>
    count ? `${percent.format(value / count)} (${value}/${count})` : "—";
  const metric = (
    key: "recommended" | "first" | "cited" | "withoutName" | "withName",
  ) => {
    const label =
      key === "recommended" && current.hasNamedQuestions ? "overall" : key;
    const display = (score: typeof current) => {
      if (key === "withoutName" || key === "withName")
        return rate(score[key].recommended, score[key].valid);
      return rate(score[key], key === "first" ? score.ranked : score.valid);
    };
    return (
      <div>
        <dt>{t(label)}</dt>
        <dd>
          {previous && <span>{display(previous)} → </span>}
          {display(current)}
        </dd>
      </div>
    );
  };
  const pageCard = (page: Opportunity) => {
    const { item, url, sample } = page;
    const hits = organic
      ?.flatMap(({ cohort, evidence }) => {
        const { protocol } = cohort;
        if (
          !evidence ||
          cohort.question_binding?.purpose === "frozen_evaluation" ||
          cohort.query !== sample.conditions.question ||
          protocol.country !== sample.conditions.market ||
          protocol.language !== sample.conditions.language
        )
          return [];
        return evidence.observation.results.flatMap((row) =>
          row.kind === "organic" &&
          row.normalized_url === url &&
          row.organic_rank
            ? [
                {
                  protocol,
                  time: evidence.evidence_time,
                  rank: row.organic_rank,
                },
              ]
            : [],
        );
      })
      .sort((a, b) => Date.parse(b.time) - Date.parse(a.time));
    const latest = hits?.[0];
    return (
      <article key={url}>
        <div className="impact-line">
          {simulation ? (
            <strong>{new URL(url).hostname}</strong>
          ) : (
            <a href={url} target="_blank" rel="noopener noreferrer">
              {new URL(url).hostname}
            </a>
          )}
          <small>
            {t("gap", {
              answers: page.answers,
              questions: page.questions.size,
              providers: page.providers.size,
            })}
          </small>
        </div>
        <strong>{sample.conditions.question}</strong>
        <p>
          {t("example", { name: item.name })} ·{" "}
          {simulation ? sample.conditions.model : sample.conditions.provider}
        </p>
        <blockquote>{item.evidence_quote}</blockquote>
        {latest && (
          <p>
            {t("seo", { engine: latest.protocol.engine, rank: latest.rank })} ·{" "}
            {latest.protocol.device} ·{" "}
            {latest.protocol.city || latest.protocol.country} ·{" "}
            {new Date(latest.time).toLocaleString(i18n.language)}
          </p>
        )}
        {followUp?.(page)}
      </article>
    );
  };
  return (
    <section
      className="measurement-impact"
      aria-label={t("summary", { name: target.name })}
    >
      <div className="impact-line">
        <strong>{t("summary", { name: target.name })}</strong>
        <small>
          {comparison
            ? t("paired", { count: comparison.pairs.length })
            : t("coverage", { valid: current.valid, total: samples.length })}
        </small>
        {comparison && comparison.change !== null && (
          <strong
            className="impact-change"
            data-direction={Math.sign(comparison.change)}
          >
            {current.hasNamedQuestions && `${t("overall")} `}
            {t("pp", { value: points.format(comparison.change) })}
          </strong>
        )}
      </div>
      {comparison && <small>{t("order")}</small>}
      {current.hasNamedQuestions && (
        <>
          <dl className="impact-question-rates">
            {metric("withoutName")}
            {metric("withName")}
          </dl>
          <small>{t("questionGrouping")}</small>
        </>
      )}
      <dl>
        {metric("recommended")}
        {metric("first")}
        {metric("cited")}
      </dl>
      {comparison && (
        <RecommendationChanges
          key={`changes/${target.kind}/${target.name}`}
          comparison={comparison}
          simulation={simulation}
        />
      )}
      {gaps.length > 0 && (
        <button
          className="impact-jump"
          type="button"
          onClick={() => nextPage.current?.focus()}
        >
          {t("priority", { site: new URL(gaps[0].url).hostname })} ↓
        </button>
      )}
      {comparison &&
        (comparison.excludedBefore > 0 || comparison.excludedAfter > 0) && (
          <p>
            {t("excluded", {
              left: comparison.excludedBefore,
              right: comparison.excludedAfter,
            })}
          </p>
        )}
      {comparison?.change === null && (
        <p>{t(comparison.matched.length ? "noPicks" : "none")}</p>
      )}
      {(comparison?.matched.length ?? samples.length) > 0 && (
        <div
          className="impact-priorities"
          key={`${target.kind}/${target.name}`}
        >
          <TrackedComparison
            targets={tracked.filter((item) => item.kind === target.kind)}
            samples={comparison?.matched.map((pair) => pair.current) ?? samples}
            baseline={comparison?.matched.map((pair) => pair.previous)}
            active={target}
          >
            {gaps.length > 0 && (
              <section
                className="impact-next-page"
                ref={nextPage}
                tabIndex={-1}
                aria-label={t("gaps")}
              >
                <h4>{t("gaps")}</h4>
                {pageCard(gaps[0])}
                {gaps.length > 1 && (
                  <details>
                    <summary>{t("more", { count: gaps.length - 1 })}</summary>
                    {gaps.slice(1).map(pageCard)}
                  </details>
                )}
              </section>
            )}
          </TrackedComparison>
        </div>
      )}
      <small>{t("tally")}</small>
      {comparison && (
        <CitationChanges
          pages={citationCoverage(comparison.pairs, target)}
          simulation={simulation}
        />
      )}
      {organic?.length ? (
        <SearchEvidence
          rows={searchComparison(
            samples,
            target,
            organic,
            baselineOrganic,
            comparison?.pairs,
          )}
          name={target.name}
          simulation={simulation}
        />
      ) : null}
    </section>
  );
}
