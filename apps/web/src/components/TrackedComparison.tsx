import { useTranslation } from "react-i18next";
import { useState, type ReactNode } from "react";
import { Button } from "@fluentui/react-components";
import {
  canDiscussSample,
  type MeasurementPeriodSample,
} from "../api/measurementReports";
import type { MentionItem } from "../api/mentions";
import type { MeasurementTarget } from "../api/projects";
import "../i18n/measurementOutcome";
import { trackedShare, type AnswerExcerpt } from "./trackedShare";

const tones = ["positive", "mixed", "negative", "neutral", "unknown"] as const;

export type VerifyMention = (
  sample: MeasurementPeriodSample,
  item: MentionItem,
) => void;

export function TrackedComparison({
  targets,
  samples,
  baseline,
  active,
  onVerify,
  children,
}: {
  targets: readonly MeasurementTarget[];
  samples: MeasurementPeriodSample[];
  baseline?: MeasurementPeriodSample[];
  active: MeasurementTarget;
  onVerify?: VerifyMention;
  children: ReactNode;
}) {
  const { t, i18n } = useTranslation("measurementImpact");
  const ordered = [active, ...targets.filter((t) => t.name !== active.name)];
  const now = trackedShare(ordered, samples, baseline);
  const then = baseline && trackedShare(ordered, baseline, samples);
  const group = ordered.length > 1;
  if (!group && !now.complete && !now.rows.some((r) => r.examples.length))
    return children;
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
  function row(i: number) {
    const { target, picks, mentions, tones: counts, examples } = now.rows[i];
    return (
      <div key={target.name} className="tracked-row" data-active={i === 0}>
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
          {i > 0 && (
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
            active={i === 0}
            onVerify={i === 0 ? onVerify : undefined}
          />
        )}
      </div>
    );
  }
  return (
    <>
      <section className="tracked-comparison">
        <h4>{t("mentions")}</h4>
        {row(0)}
      </section>
      {children}
      {group && (
        <details className="tracked-peers">
          <summary>{t("peers")}</summary>
          {now.rows.slice(1).map((_, i) => row(i + 1))}
          <small>{t("shareBasis")}</small>
        </details>
      )}
      <small className="tracked-basis">{t("mentionBasis")}</small>
    </>
  );
}

function preview({ items, tone }: AnswerExcerpt) {
  const representative = items.find(
    (item) => (item.stance ?? "unknown") === tone,
  );
  if (representative) return [representative];
  const positive = items.find((item) => item.stance === "positive");
  const negative = items.find((item) => item.stance === "negative");
  return items.filter((item) => item === positive || item === negative);
}

function Excerpts({
  name,
  examples,
  active,
  onVerify,
}: {
  name: string;
  examples: AnswerExcerpt[];
  active: boolean;
  onVerify?: VerifyMention;
}) {
  const { t } = useTranslation("measurementImpact");
  const { t: outcome } = useTranslation("measurementOutcome");
  const [limit, setLimit] = useState(0);
  const priority = ({ covered, tone }: AnswerExcerpt) =>
    !covered ? 2 : tone === "negative" || tone === "mixed" ? 0 : 1;
  const ordered = [...examples].sort((a, b) => priority(a) - priority(b));
  const excerpt = (answer: AnswerExcerpt, index: number) => {
    const { sample, covered, tone } = answer;
    const items = limit ? answer.items : preview(answer);
    return (
      <article key={index}>
        <strong>{sample.conditions.question}</strong>
        <small>
          {sample.conditions.model} ·{" "}
          {outcome(tone === "unknown" ? "stanceUnknown" : `stance_${tone}`)}
          {!covered && ` · ${t("excerptOnly")}`}
        </small>
        {items.map((item, i) => (
          <div key={i}>
            <blockquote>
              {items.length > 1 && (
                <small>{t(`tone.${item.stance ?? "unknown"}`)} · </small>
              )}
              {item.description_quote}
            </blockquote>
            {onVerify && canDiscussSample(sample) && (
              <Button
                size="small"
                appearance="subtle"
                onClick={() => onVerify(sample, item)}
              >
                {t("verifyQuote")}
              </Button>
            )}
          </div>
        ))}
      </article>
    );
  };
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
