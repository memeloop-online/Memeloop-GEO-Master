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
  type PageEvidence,
  type SubjectsOf,
} from "./impactMetrics";
import "../i18n/measurementImpact";
import { TrackedComparison, type MentionActions } from "./TrackedComparison";
import { citationCoverage } from "./citationCoverage";
import { CitationChanges } from "./CitationChanges";
import { OpportunityCard } from "./OpportunityCard";
import { opportunitySites, type OpportunitySite } from "./opportunitySites";
import { RecommendationChanges } from "./RecommendationChanges";
import { RecommendationSegments } from "./RecommendationSegments";
import { SearchEvidence } from "./SearchEvidence";
import { searchComparison } from "./searchComparison";
import "./MeasurementImpact.css";

export function MeasurementImpact({
  samples,
  baseline,
  target,
  tracked = [target],
  followUp,
  mentionActions,
  baselineNotes,
  questionSource,
  intentOf,
  subjectsOf,
  organic,
  baselineOrganic,
  simulation = false,
}: {
  samples: MeasurementPeriodSample[];
  baseline?: MeasurementPeriodSample[];
  target: MeasurementTarget;
  tracked?: readonly MeasurementTarget[];
  followUp?: (evidence: PageEvidence) => ReactNode;
  mentionActions?: MentionActions;
  baselineNotes?: (
    samples: MeasurementPeriodSample[],
    pairs: ReturnType<typeof compareMeasurements>["matched"],
  ) => ReactNode;
  questionSource?: (sample: MeasurementPeriodSample) => ReactNode;
  intentOf?: (sample: MeasurementPeriodSample) => string | undefined;
  subjectsOf?: SubjectsOf;
  organic?: MeasurementPeriodSearchSample[];
  baselineOrganic?: MeasurementPeriodSearchSample[];
  simulation?: boolean;
}) {
  const { t, i18n } = useTranslation("measurementImpact");
  const nextPage = useRef<HTMLElement>(null);
  const comparison =
    baseline && compareMeasurements(baseline, samples, target, subjectsOf);
  const current = comparison?.right ?? visibility(samples, target, subjectsOf);
  const groups = (["withoutName", "withName"] as const).filter(
    (key) => current[key].valid > 0,
  );
  const split = groups.some((key) => current[key].valid < current.valid);
  const primary = split ? "overall" : (groups[0] ?? "recommended");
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
  const [priority, ...others] = opportunitySites(
    citationGaps(currentSamples, target),
  );
  const rate = (value: number, count: number) =>
    count ? `${percent.format(value / count)} (${value}/${count})` : "—";
  const metric = (
    key: "recommended" | "first" | "cited" | "withoutName" | "withName",
  ) => {
    const label = key === "recommended" ? primary : key;
    const display = (score: typeof current) => {
      if (key === "withoutName" || key === "withName")
        return rate(score[key].recommended, score[key].valid);
      return rate(score[key], key === "first" ? score.ranked : score.valid);
    };
    return (
      <div key={key}>
        <dt>{t(label)}</dt>
        <dd>
          {previous && <span>{display(previous)} → </span>}
          {display(current)}
        </dd>
      </div>
    );
  };
  const pageCard = (page: Opportunity, site: OpportunitySite) => (
    <OpportunityCard
      key={page.url}
      page={page}
      showPath={site.pages.length > 1}
      organic={organic}
      simulation={simulation}
      followUp={followUp}
      questionSource={questionSource}
    />
  );
  const siteCoverage = (site: OpportunitySite) =>
    t("siteCoverage", {
      pages: site.pages.length,
      questions: site.questions.size,
      providers: site.providers.size,
      answers: site.answers.size,
    });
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
            {split && `${t("overall")} `}
            {t("pp", { value: points.format(comparison.change) })}
          </strong>
        )}
      </div>
      {comparison && <small>{t("order")}</small>}
      {split && (
        <>
          <dl className="impact-question-rates">{groups.map(metric)}</dl>
          <small>{t("questionGrouping")}</small>
        </>
      )}
      {subjectsOf && current.unclassified > 0 && (
        <small>{t("unclassified", { count: current.unclassified })}</small>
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
      {baseline && comparison && baselineNotes?.(baseline, comparison.matched)}
      {priority && (
        <button
          className="impact-jump"
          type="button"
          onClick={() => nextPage.current?.focus()}
        >
          {t("priority", { site: priority.host })} ↓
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
            intentOf={intentOf}
            mentionActions={mentionActions}
          >
            {priority && (
              <section
                className="impact-next-page"
                ref={nextPage}
                tabIndex={-1}
                aria-label={t("gaps")}
              >
                <h4>{t("gaps")}</h4>
                {priority.pages.length > 1 && (
                  <small>{siteCoverage(priority)}</small>
                )}
                {pageCard(priority.pages[0], priority)}
                {priority.pages.length > 1 && (
                  <details key={priority.host}>
                    <summary>
                      {t("more", { count: priority.pages.length - 1 })}
                    </summary>
                    {priority.pages
                      .slice(1)
                      .map((page) => pageCard(page, priority))}
                  </details>
                )}
                {others.map((site) => (
                  <details key={site.host}>
                    <summary>
                      {site.host} · {siteCoverage(site)}
                    </summary>
                    {site.pages.map((page) => pageCard(page, site))}
                  </details>
                ))}
              </section>
            )}
          </TrackedComparison>
        </div>
      )}
      <small>{t("tally")}</small>
      <RecommendationSegments
        target={target}
        samples={samples}
        baseline={baseline}
        simulation={simulation}
        comparison={comparison}
        intentOf={intentOf}
      />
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
