import { useTranslation } from "react-i18next";
import type { RecommendationItem } from "../api/recommendations";
import type { SourcePage } from "./answerSources";

type Pages = ReadonlyMap<string, SourcePage>;
export type RetestBaseline = {
  items: RecommendationItem[] | null;
  pages: Pages;
};

function link(url: string) {
  const { host, pathname, search, hash } = new URL(url);
  return (
    <a key={url} href={url} target="_blank" rel="noopener noreferrer">
      {host + pathname + search + hash}
    </a>
  );
}

export function RetestCitations({
  before,
  after,
}: {
  before: Pages;
  after: Pages;
}) {
  const { t } = useTranslation("measurementOutcome");
  const changes = [
    {
      label: t("newPages"),
      urls: [...after.keys()].filter((url) => !before.has(url)),
    },
    {
      label: t("previousPages"),
      urls: [...before.keys()].filter((url) => !after.has(url)),
    },
  ].filter(({ urls }) => urls.length);
  if (!changes.length) return null;
  return (
    <section
      className="measurement-retest-citations"
      aria-label={t("citationChanges")}
    >
      <h4>{t("citationChanges")}</h4>
      {changes.map(({ label, urls }) => (
        <div key={label}>
          <strong>{label}</strong>
          {link(urls[0])}
          {urls.length > 1 && (
            <details>
              <summary>
                {t("moreCitationPages", { count: urls.length - 1 })}
              </summary>
              {urls.slice(1).map(link)}
            </details>
          )}
        </div>
      ))}
    </section>
  );
}
