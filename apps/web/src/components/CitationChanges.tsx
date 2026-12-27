import { Button } from "@fluentui/react-components";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { citationSites, type PageCoverage } from "./citationCoverage";
import "../i18n/citationSites";

const changes = ["lost", "gained", "retained"] as const;

export function CitationChanges({
  pages,
  simulation,
}: {
  pages: PageCoverage[];
  simulation: boolean;
}) {
  const { t } = useTranslation("measurementImpact");
  const { t: siteText } = useTranslation("citationSites");
  const [limit, setLimit] = useState(3);
  if (!pages.length) return null;
  const sites = citationSites(pages);
  return (
    <section className="citation-changes">
      <h4>{t("citationChanges")}</h4>
      <small>{t("citationBasis")}</small>
      {sites.slice(0, limit).map((site) =>
        site.pages.length === 1 ? (
          <PageCard
            key={site.pages[0].url}
            page={site.pages[0]}
            simulation={simulation}
          />
        ) : (
          <article key={site.host}>
            <div className="impact-line">
              <strong>{site.host}</strong>
              <small>
                {t("questionReach", {
                  before: site.previous,
                  after: site.current,
                })}
              </small>
            </div>
            <p>
              {siteText("answers", {
                gained: site.gained,
                retained: site.retained,
                lost: site.lost,
              })}
            </p>
            <details>
              <summary>
                {siteText("pages", { count: site.pages.length })}
              </summary>
              {site.pages.map((page) => (
                <PageCard key={page.url} page={page} simulation={simulation} />
              ))}
            </details>
          </article>
        ),
      )}
      {sites.length > limit && (
        <Button size="small" onClick={() => setLimit(limit + 5)}>
          {siteText("more")}
        </Button>
      )}
    </section>
  );
}

function PageCard({
  page,
  simulation,
}: {
  page: PageCoverage;
  simulation: boolean;
}) {
  const { t } = useTranslation("measurementImpact");
  const { host, pathname, search, hash } = new URL(page.url);
  const label = `${host}${pathname}${search}${hash}`;
  return (
    <article>
      <div className="impact-line">
        {simulation ? (
          <strong>{label}</strong>
        ) : (
          <a href={page.url} target="_blank" rel="noopener noreferrer">
            {label}
          </a>
        )}
        <small>
          {t("questionReach", {
            before: page.previous.size,
            after: page.current.size,
          })}
        </small>
      </div>
      {changes.map((change) =>
        page[change].length ? (
          <CitationExamples
            key={change}
            label={t(change, { count: page[change].length })}
            examples={page[change]}
            simulation={simulation}
          />
        ) : null,
      )}
    </article>
  );
}

function CitationExamples({
  label,
  examples,
  simulation,
}: {
  label: string;
  examples: PageCoverage["lost"];
  simulation: boolean;
}) {
  const { t } = useTranslation("measurementImpact");
  const [limit, setLimit] = useState(0);
  const questions = new Map<string, typeof examples>();
  for (const example of examples.slice(0, limit)) {
    const question = example.sample.conditions.question;
    const rows = questions.get(question) ?? [];
    rows.push(example);
    questions.set(question, rows);
  }
  return (
    <details onToggle={(event) => setLimit(event.currentTarget.open ? 5 : 0)}>
      <summary>{label}</summary>
      {[...questions].map(([question, answers]) => (
        <div key={question}>
          <strong>{question}</strong>
          {answers.map(({ sample, quote }) => (
            <blockquote key={`${sample.target_id}:${sample.attempt_id}`}>
              <small>
                {!simulation && `${sample.conditions.provider} · `}
                {sample.conditions.model}
              </small>
              <br />
              {quote}
            </blockquote>
          ))}
        </div>
      ))}
      {limit > 0 && limit < examples.length && (
        <Button size="small" onClick={() => setLimit(limit + 5)}>
          {t("moreQuotes")}
        </Button>
      )}
    </details>
  );
}
