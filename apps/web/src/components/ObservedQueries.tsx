import { useTranslation } from "react-i18next";
import "../i18n/measurementImpact";

export function ObservedQueries({
  queries,
  simulation = false,
}: {
  queries: unknown;
  simulation?: boolean;
}) {
  const { t } = useTranslation("measurementImpact");
  if (
    !Array.isArray(queries) ||
    !queries.length ||
    !queries.every((query) => typeof query === "string" && query.trim())
  )
    return null;
  return (
    <p>
      {t(simulation ? "simulatedQueries" : "searchQueries", {
        queries: queries.join(" · "),
      })}
    </p>
  );
}
