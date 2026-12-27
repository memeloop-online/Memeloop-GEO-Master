import { Button } from "@fluentui/react-components";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { PageCoverage } from "./citationCoverage";

const changes = ["lost", "gained", "retained"] as const;

export function CitationChanges({
  pages,
  simulation,
}: {
  pages: PageCoverage[];
  simulation: boolean;
}) {
  const { t } = useTranslation("measurementImpact");
  const [limit, setLimit] = useState(3);
  if (!pages.length) return null;
  return (
    <section className="citation-changes">
      <h4>{t("citationChanges")}</h4>
      <small>{t("citationBasis")}</small>
      {pages.slice(0, limit).map((page) => {
        const { host, pathname, search, hash } = new URL(page.url);
        const label = `${host}${pathname}${search}${hash}`;
        return (
          <article key={page.url}>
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
      })}
      {pages.length > limit && (
        <Button size="small" onClick={() => setLimit(limit + 5)}>
          {t("morePages")}
        </Button>
      )}
    </section>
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
