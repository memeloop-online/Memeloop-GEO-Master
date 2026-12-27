import { isMeasurementFocus } from "../api/measurementFocus";
import type {
  MeasurementPeriodSample as Answer,
  MeasurementPeriodSearchSample as Search,
} from "../api/measurementReports";
import type { MeasurementTarget } from "../api/projects";
import { safeOriginalPublicUrl } from "../pages/PublicationLookupPanel";
import { recommendationEvidence } from "./impactMetrics";

const questionKey = (query: string, country: string, language: string) =>
  JSON.stringify([query, country, language]);

// Match the search index's page identity while preserving query parameters.
const pageUrl = (url: string) => url.split("#", 1)[0];

function compareConditions(current: Search, previous?: Search) {
  if (!previous?.evidence || !current.evidence) return;
  const left = previous.evidence.observation.actual_conditions;
  const right = current.evidence.observation.actual_conditions;
  let verified = true;
  for (const key of [
    "country",
    "city",
    "language",
    "device",
    "login",
    "personalization",
  ]) {
    const a = left[key]?.value;
    const b = right[key]?.value;
    if (a && b && a !== b) return "different";
    if (!a && !b && key === "city" && !current.cohort.protocol.city) continue;
    if (!a || !b) verified = false;
  }
  return verified ? "verified" : "unknown";
}

function latestSearches(searches: Search[]) {
  const latest = new Map<string, Search>();
  for (const sample of searches) {
    const { query, protocol, target, source_key, question_binding } =
      sample.cohort;
    if (
      question_binding?.purpose === "frozen_evaluation" ||
      target?.kind !== "url"
    )
      continue;
    const key = JSON.stringify([
      query,
      source_key,
      pageUrl(target.url),
      Object.keys(protocol)
        .sort()
        .map((key) => [key, protocol[key]]),
      sample.cohort.target_rule_version,
    ]);
    const previous = latest.get(key);
    if (
      !previous ||
      Date.parse(sample.cohort.scheduled_at) >
        Date.parse(previous.cohort.scheduled_at)
    )
      latest.set(key, sample);
  }
  return latest;
}

function byQuestion(
  answers: Answer[],
  target: MeasurementTarget,
  eligible?: Set<Answer>,
) {
  const index = new Map<
    string,
    { total: number; citations: Map<string, number> }
  >();
  for (const answer of answers) {
    if (answer.question_binding?.purpose === "frozen_evaluation") continue;
    const { question, market, language } = answer.conditions;
    const key = questionKey(question, market, language);
    const row = index.get(key) ?? {
      total: 0,
      citations: new Map<string, number>(),
    };
    index.set(key, row);
    if (eligible && !eligible.has(answer)) continue;
    const items = recommendationEvidence(answer);
    if (!items) continue;
    row.total++;
    const urls = new Set(
      items
        .filter((item) => isMeasurementFocus(item, [target]))
        .flatMap((item) => item.citation_urls.map(pageUrl)),
    );
    for (const url of urls)
      row.citations.set(url, (row.citations.get(url) ?? 0) + 1);
  }
  return index;
}

export function searchComparison(
  samples: Answer[],
  target: MeasurementTarget,
  searches: Search[],
  baseline: Search[] = [],
  pairs?: { previous: Answer; current: Answer }[],
) {
  const answers = byQuestion(
    samples,
    target,
    pairs && new Set(pairs.map((p) => p.current)),
  );
  const earlier =
    pairs &&
    byQuestion(
      pairs.map((p) => p.previous),
      target,
    );
  const previous = latestSearches(baseline);
  return [...latestSearches(searches)].flatMap(([key, sample]) => {
    const { query, protocol, target: page } = sample.cohort;
    const question = questionKey(query, protocol.country, protocol.language);
    const group = answers.get(question);
    const url =
      page?.kind === "url" && safeOriginalPublicUrl(pageUrl(page.url));
    if (!group || !url) return [];
    const before = earlier?.get(question);
    const prior = previous.get(key);
    return [
      {
        sample,
        url,
        query,
        protocol,
        previous: prior,
        conditions: compareConditions(sample, prior),
        cited: group.citations.get(url) ?? 0,
        total: group.total,
        before: before && {
          cited: before.citations.get(url) ?? 0,
          total: before.total,
        },
      },
    ];
  });
}
