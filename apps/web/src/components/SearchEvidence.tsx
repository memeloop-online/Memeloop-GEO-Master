import { useTranslation } from "react-i18next";
import type { MeasurementPeriodSearchSample as Search } from "../api/measurementReports";
import type { searchComparison } from "./searchComparison";

type Row = ReturnType<typeof searchComparison>[number];

export function SearchEvidence({
  rows,
  name,
  simulation,
}: {
  rows: Row[];
  name: string;
  simulation: boolean;
}) {
  const { t, i18n } = useTranslation("measurementImpact");
  if (!rows.length) return null;
  function rank(sample: Search) {
    const match = sample.evidence?.target_match;
    if (!match) return t("searchMissing");
    if (match.status === "hit")
      return t("searchRank", { rank: Math.min(...match.organic_ranks) });
    if (match.status === "not_found_within_depth")
      return t("searchOutside", { depth: match.covered_depth });
    return t("searchUnknown");
  }
  const citations = ({ cited, total }: Pick<Row, "cited" | "total">) =>
    total ? `${cited}/${total}` : t("answerMissing");
  const render = (row: Row) => {
    const { sample, previous, protocol, url } = row;
    const time = sample.evidence?.evidence_time ?? sample.cohort.scheduled_at;
    return (
      <article key={sample.cohort.measurement_id}>
        <strong>{row.query}</strong>
        {simulation ? (
          <span>{url}</span>
        ) : (
          <a href={url} target="_blank" rel="noopener noreferrer">
            {url}
          </a>
        )}
        <span>
          {t("searchPosition", { engine: protocol.engine })}{" "}
          {previous && row.conditions !== "different" && `${rank(previous)} → `}
          {rank(sample)}
        </span>
        {row.conditions === "different" && previous && (
          <small>{t("searchDifferent", { rank: rank(previous) })}</small>
        )}
        {row.conditions === "unknown" && !simulation && (
          <small>{t("searchUnverified")}</small>
        )}
        <span>
          {t("searchCited", { name })}{" "}
          {row.before && `${citations(row.before)} → `}
          {citations(row)}
        </span>
        <small>
          {protocol.city || protocol.country} ·{" "}
          {t(`devices.${protocol.device}`, { defaultValue: protocol.device })} ·{" "}
          {new Date(time).toLocaleString(i18n.language)}
        </small>
      </article>
    );
  };
  return (
    <>
      <h4>{t("searchComparison")}</h4>
      {render(rows[0])}
      {rows.length > 1 && (
        <details>
          <summary>{t("searchMore", { count: rows.length - 1 })}</summary>
          {rows.slice(1).map(render)}
        </details>
      )}
    </>
  );
}
