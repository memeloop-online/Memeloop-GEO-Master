import type { MeasurementPeriodSample as Sample } from "../api/measurementReports";
import { isMeasurementFocus } from "../api/measurementFocus";
import type { MeasurementTarget } from "../api/projects";
import type { QuestionSubject } from "../api/questions";
import {
  decodeVerifiedRecommendations,
  type RecommendationItem,
} from "../api/recommendations";
import { safeOriginalPublicUrl } from "../pages/PublicationLookupPanel";
import {
  comparisonKey,
  questionComparisonKey,
  recommendationFrequency,
} from "./recommendationComparison";

export function recommendationEvidence(sample: Sample) {
  if (!sample.observation?.raw_answer.trim()) return null;
  const items = decodeVerifiedRecommendations(sample.recommendations);
  if (!items) return null;
  const sources = new Set(
    sample.observation.citations.map(safeOriginalPublicUrl),
  );
  return items.map((item) => ({
    ...item,
    citation_urls: [
      ...new Set(
        item.citation_urls
          .map(safeOriginalPublicUrl)
          .filter((url): url is string => !!url && sources.has(url)),
      ),
    ],
  }));
}

export type SubjectsOf = (sample: Sample) => QuestionSubject[] | undefined;

function namesTarget(
  sample: Sample,
  target: MeasurementTarget,
  subjectsOf?: SubjectsOf,
) {
  const subjects = sample.question_binding
    ? subjectsOf?.(sample)
    : (sample.named_entities ?? subjectsOf?.(sample));
  return subjects?.some((subject) => isMeasurementFocus(subject, [target]));
}

type Answer = {
  items: RecommendationItem[] | null;
  named: boolean | undefined;
};

export function visibility(
  samples: Sample[],
  target: MeasurementTarget,
  subjectsOf?: SubjectsOf,
) {
  return summarize(
    samples.map((sample) => ({
      items: recommendationEvidence(sample),
      named: namesTarget(sample, target, subjectsOf),
    })),
    target,
  );
}

function summarize(answers: Answer[], target: MeasurementTarget) {
  const frequency = recommendationFrequency(answers, target);
  const withName = recommendationFrequency(
    answers.filter((a) => a.named),
    target,
  );
  const withoutName = recommendationFrequency(
    answers.filter((a) => a.named === false),
    target,
  );
  const cited = answers.filter(({ items }) =>
    items?.some(
      (item) => isMeasurementFocus(item, [target]) && item.citation_urls.length,
    ),
  ).length;
  return {
    ...frequency,
    cited,
    first: frequency.ranks.get(1) ?? 0,
    unclassified: frequency.valid - withName.valid - withoutName.valid,
    withName,
    withoutName,
  };
}

export interface PageEvidence {
  url: string;
  sample: Sample;
  item: RecommendationItem;
}

export interface Opportunity {
  url: string;
  evidence: PageEvidence[];
  answers: number;
  questions: Set<string>;
  providers: Set<string>;
}

/** Count each answer once per page, using only citations bound to the recommended entity. */
export function citationGaps(samples: Sample[], target: MeasurementTarget) {
  const pages = new Map<string, Opportunity>();
  for (const sample of samples) {
    if (sample.question_binding?.purpose === "frozen_evaluation") continue;
    const items = recommendationEvidence(sample);
    if (!items) continue;
    const matches = items.filter((item) => isMeasurementFocus(item, [target]));
    const rank = matches[0]?.rank;
    const seen = new Set<string>();
    for (const item of items) {
      if (item.kind !== target.kind || matches.includes(item)) continue;
      if (
        matches.length &&
        (rank == null ||
          item.rank == null ||
          item.rank >= rank ||
          matches.some((entry) => entry.rank !== rank))
      )
        continue;
      for (const url of item.citation_urls) {
        const entry: Opportunity = pages.get(url) ?? {
          url,
          evidence: [],
          answers: 0,
          questions: new Set<string>(),
          providers: new Set<string>(),
        };
        entry.evidence.push({ url, sample, item });
        if (!seen.has(url)) entry.answers++;
        seen.add(url);
        entry.questions.add(sample.conditions.question);
        entry.providers.add(sample.conditions.provider);
        pages.set(url, entry);
      }
    }
  }
  return [...pages.values()].sort(
    (a, b) =>
      b.questions.size - a.questions.size ||
      b.providers.size - a.providers.size ||
      b.answers - a.answers ||
      a.url.localeCompare(b.url),
  );
}

function index(samples: Sample[]) {
  const rows = new Map<string, Sample | null>();
  for (const sample of samples) {
    const key = JSON.stringify([
      comparisonKey({
        ...sample.conditions,
        question_binding: sample.question_binding ?? undefined,
      }),
      sample.conditions.sample_ordinal,
      sample.question_binding?.purpose,
    ]);
    rows.set(key, rows.has(key) ? null : sample);
  }
  return rows;
}

/** Pair once per exact sampling slot; gaps and ambiguous repeats stay outside both rates. */
export function compareMeasurements(
  before: Sample[],
  after: Sample[],
  target: MeasurementTarget,
  subjectsOf?: SubjectsOf,
) {
  const original = index(before);
  const matched = [];
  for (const [key, current] of index(after)) {
    const previous = original.get(key);
    if (
      previous?.observation?.raw_answer.trim() &&
      current?.observation?.raw_answer.trim()
    )
      matched.push({ previous, current });
  }
  const pairs = [];
  const earlier: Answer[] = [];
  const later: Answer[] = [];
  const changes = new Map<string, RecommendationChange[]>();
  let gained = 0;
  let lost = 0;
  let evaluationPairs = 0;
  const picks = (item: RecommendationItem) =>
    isMeasurementFocus(item, [target]);
  for (const pair of matched) {
    const { previous, current } = pair;
    const beforeItems = recommendationEvidence(previous);
    const afterItems = recommendationEvidence(current);
    if (!beforeItems || !afterItems) continue;
    pairs.push(pair);
    const priorName = namesTarget(previous, target, subjectsOf);
    const nextName = namesTarget(current, target, subjectsOf);
    const named = priorName === nextName ? nextName : undefined;
    earlier.push({ items: beforeItems, named });
    later.push({ items: afterItems, named });
    if (current.question_binding?.purpose === "frozen_evaluation") {
      evaluationPairs++;
      continue;
    }
    const prior = beforeItems.find(picks);
    const next = afterItems.find(picks);
    let change: RecommendationChange;
    if (prior && !next) {
      change = { sample: previous, item: prior, change: "lost" };
      lost++;
    } else if (next && !prior) {
      change = { sample: current, item: next, change: "gained" };
      gained++;
    } else continue;
    const key = questionComparisonKey({
      ...current.conditions,
      question_binding: current.question_binding ?? undefined,
    });
    const rows = changes.get(key) ?? [];
    rows.push(change);
    changes.set(key, rows);
  }
  const left = summarize(earlier, target);
  const right = summarize(later, target);
  return {
    matched,
    pairs,
    changes,
    gained,
    lost,
    evaluationPairs,
    left,
    right,
    excludedBefore: before.length - pairs.length,
    excludedAfter: after.length - pairs.length,
    change: pairs.length
      ? (100 * (right.recommended - left.recommended)) / pairs.length
      : null,
  };
}

interface RecommendationChange {
  sample: Sample;
  item: RecommendationItem;
  change: "lost" | "gained";
}
