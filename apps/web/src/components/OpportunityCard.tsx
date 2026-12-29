import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { MeasurementPeriodSearchSample } from "../api/measurementReports";
import type { Opportunity, PageEvidence } from "./impactMetrics";
import { ObservedQueries } from "./ObservedQueries";

function evidenceId({ sample, item }: PageEvidence) {
  return `${sample.plan_id}/${sample.target_id}/${sample.attempt_id}/${item.mention_order}`;
}

function latestHit(
  { sample, url }: PageEvidence,
  organic: MeasurementPeriodSearchSample[],
) {
  const { question, market, language } = sample.conditions;
  return organic
    .flatMap(({ cohort, evidence }) => {
      const { protocol } = cohort;
      if (
        !evidence ||
        cohort.question_binding?.purpose === "frozen_evaluation" ||
        cohort.query !== question ||
        protocol.country !== market ||
        protocol.language !== language
      )
        return [];
      const row = evidence.observation.results.find(
        (result) =>
          result.kind === "organic" &&
          result.normalized_url === url &&
          result.organic_rank,
      );
      return row
        ? [{ protocol, time: evidence.evidence_time, rank: row.organic_rank }]
        : [];
    })
    .sort((a, b) => Date.parse(b.time) - Date.parse(a.time))[0];
}

export function OpportunityCard({
  page,
  showPath,
  organic = [],
  simulation,
  followUp,
  questionSource,
}: {
  page: Opportunity;
  showPath: boolean;
  organic?: MeasurementPeriodSearchSample[];
  simulation: boolean;
  followUp?: (evidence: PageEvidence) => ReactNode;
  questionSource?: (sample: PageEvidence["sample"]) => ReactNode;
}) {
  const { t, i18n } = useTranslation("measurementImpact");
  const [selected, setSelected] = useState("");
  const [expanded, setExpanded] = useState(false);
  const current =
    page.evidence.find((row) => evidenceId(row) === selected) ??
    page.evidence[0];
  const { item, url, sample } = current;
  const latest = latestHit(current, organic);
  const { hostname: site, pathname, search } = new URL(url);
  const label = showPath ? `${site}${pathname}${search}` : site;
  return (
    <article>
      <div className="impact-line">
        {simulation ? (
          <strong>{label}</strong>
        ) : (
          <a href={url} target="_blank" rel="noopener noreferrer">
            {label}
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
      {page.evidence.length > 1 && (
        <details
          className="impact-evidence"
          onToggle={(event) => setExpanded(event.currentTarget.open)}
        >
          <summary>
            {t("switchEvidence", {
              index: page.evidence.indexOf(current) + 1,
              count: page.evidence.length,
            })}
          </summary>
          {expanded && (
            <div role="group" aria-label={t("chooseEvidence", { site })}>
              {page.evidence.map((row) => {
                const { conditions } = row.sample;
                const id = evidenceId(row);
                return (
                  <button
                    type="button"
                    key={id}
                    aria-pressed={row === current}
                    onClick={(event) => {
                      setSelected(id);
                      const list = event.currentTarget.closest("details")!;
                      list.open = false;
                      list.querySelector("summary")!.focus();
                    }}
                  >
                    {conditions.question}
                    <br />
                    <small>
                      {conditions.model} · {row.item.name}
                      {!simulation &&
                        ` · ${conditions.provider} · ${t("pickSample", { market: conditions.market, number: conditions.sample_ordinal })}`}
                    </small>
                  </button>
                );
              })}
            </div>
          )}
        </details>
      )}
      <div className="impact-line">
        <strong>{sample.conditions.question}</strong>
        {questionSource?.(sample)}
      </div>
      <ObservedQueries
        queries={sample.search_queries}
        simulation={simulation}
      />
      <p>
        {t("example", { name: item.name })} ·{" "}
        {simulation ? sample.conditions.model : sample.conditions.provider}
      </p>
      <blockquote>{item.evidence_quote}</blockquote>
      {latest && (
        <p>
          {t("seo", { engine: latest.protocol.engine, rank: latest.rank })} ·{" "}
          {t(`devices.${latest.protocol.device}`, {
            defaultValue: latest.protocol.device,
          })}{" "}
          · {latest.protocol.city || latest.protocol.country} ·{" "}
          {new Date(latest.time).toLocaleString(i18n.language)}
        </p>
      )}
      {followUp?.(current)}
    </article>
  );
}
