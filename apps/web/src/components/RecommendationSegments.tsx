import { useState } from "react";
import { useTranslation } from "react-i18next";
import { isMeasurementFocus } from "../api/measurementFocus";
import { intentLabel } from "../i18n/measurementImpact";
import { recommendationEvidence } from "./impactMetrics";
import { impactSegments, type Breakdown } from "./impactSegments";

type Props = Omit<Parameters<typeof impactSegments>[0], "by">;
type Group = ReturnType<typeof impactSegments>[number];

function GroupEvidence({
  group,
  target,
}: {
  group: Group;
  target: Props["target"];
}) {
  const { t } = useTranslation("measurementImpact");
  const [limit, setLimit] = useState(5);
  const entries = [
    ...group.samples.map((sample, i) => ({ sample, pair: group.pairs[i] })),
    ...group.gaps,
  ];
  const pick = (sample: Group["samples"][number]) => {
    const items = recommendationEvidence(sample);
    const quote = items?.find((item) =>
      isMeasurementFocus(item, [target]),
    )?.evidence_quote;
    return { items, quote };
  };
  return (
    <>
      {entries.slice(0, limit).map((entry, index) => {
        const { sample } = entry;
        if ("status" in entry) {
          return (
            <article key={index}>
              <strong>{sample.conditions.question}</strong>
              <small>
                {sample.conditions.model} · {sample.conditions.market} ·{" "}
                {t(entry.status)}
              </small>
            </article>
          );
        }
        const { pair } = entry;
        const { items, quote } = pick(sample);
        const previous = pair && pick(pair.previous).quote;
        return (
          <article key={`${sample.plan_id}/${sample.target_id}/${index}`}>
            <strong>{sample.conditions.question}</strong>
            <small>
              {sample.conditions.model} · {sample.conditions.market} ·{" "}
              {t(
                quote
                  ? "segmentPicked"
                  : !items
                    ? sample.observation?.raw_answer.trim()
                      ? "segmentPending"
                      : "sampleMissing"
                    : items.length
                      ? "segmentOther"
                      : "segmentEmpty",
              )}
            </small>
            {previous && !quote && (
              <blockquote>
                {t("pickLost")} · {previous}
              </blockquote>
            )}
            {quote && (
              <blockquote>
                {pair && !previous && `${t("pickGained")} · `}
                {quote}
              </blockquote>
            )}
          </article>
        );
      })}
      {limit < entries.length && (
        <button
          className="impact-jump"
          type="button"
          onClick={() => setLimit(limit + 5)}
        >
          {t("moreQuestions")}
        </button>
      )}
    </>
  );
}

export function RecommendationSegments({
  simulation,
  ...props
}: Props & { simulation: boolean }) {
  const { t, i18n } = useTranslation("measurementImpact");
  const [opened, setOpened] = useState<string>();
  const percent = new Intl.NumberFormat(i18n.language, {
    style: "percent",
    maximumFractionDigits: 1,
  });
  const points = new Intl.NumberFormat(i18n.language, {
    signDisplay: "exceptZero",
    maximumFractionDigits: 1,
  });
  const rate = ({ recommended, valid }: Group["current"]) =>
    valid
      ? `${percent.format(recommended / valid)} (${recommended}/${valid})`
      : "—";
  const priority = ({ change, current }: Group) =>
    change ?? (current.valid ? current.recommended / current.valid : Infinity);
  function breakdown(by: Breakdown) {
    const groups = impactSegments({ ...props, by });
    if (groups.length < 2) return null;
    groups.sort((a, b) => priority(a) - priority(b));
    const title = t(`${by}Rates`);
    function groupLabel(group: Group) {
      if (by === "platform") {
        const { provider, model, surface } = (
          group.samples[0] ?? group.gaps[0].sample
        ).conditions;
        return simulation
          ? model
          : `${provider} · ${surface === "consumer_web" ? t("web") : surface}`;
      }
      if (!group.key)
        return t(by === "intent" ? "intentUnknown" : "marketUnknown");
      return by === "intent" ? intentLabel(group.key) : group.key;
    }
    const row = (group: Group) => {
      const { key, current, previous, change } = group;
      const id = JSON.stringify([by, key]);
      const label = groupLabel(group);
      const allMissing = !previous && group.missing === group.samples.length;
      return (
        <details
          key={id}
          className="impact-segment"
          open={opened === id}
          onToggle={(event) => {
            const open = event.currentTarget.open;
            setOpened((current) =>
              open ? id : current === id ? undefined : current,
            );
          }}
        >
          <summary>
            {label} · {previous && current.valid > 0 && `${rate(previous)} → `}
            {current.valid
              ? rate(current)
              : allMissing
                ? t("missingCount", { count: group.missing })
                : t(previous ? "noPairs" : "segmentPending")}
            {change !== null && (
              <span
                className="impact-change"
                data-direction={Math.sign(change)}
              >
                {" · "}
                {t("pp", { value: points.format(change) })}
              </span>
            )}
            {by === "platform" && !allMissing && group.missing > 0 && (
              <small> · {t("missingCount", { count: group.missing })}</small>
            )}
            {group.baselineMissing > 0 && (
              <small>
                {" "}
                · {t("baselineMissingCount", { count: group.baselineMissing })}
              </small>
            )}
          </summary>
          {opened === id && (
            <GroupEvidence group={group} target={props.target} />
          )}
        </details>
      );
    };
    return (
      <section aria-label={title} className="impact-segments">
        <h4>{title}</h4>
        <small>{t("segmentBasis")}</small>
        {groups.slice(0, 3).map(row)}
        {groups.length > 3 && (
          <details>
            <summary>{t("moreSegments", { count: groups.length - 3 })}</summary>
            {groups.slice(3).map(row)}
          </details>
        )}
      </section>
    );
  }
  return (
    <>
      {breakdown("platform")}
      {props.intentOf && breakdown("intent")}
      {breakdown("market")}
    </>
  );
}
