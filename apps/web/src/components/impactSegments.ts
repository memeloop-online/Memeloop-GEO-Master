import type { MeasurementPeriodSample as Sample } from "../api/measurementReports";
import type { MeasurementTarget } from "../api/projects";
import {
  type compareMeasurements,
  recommendationEvidence,
} from "./impactMetrics";
import { recommendationFrequency } from "./recommendationComparison";
import { questionIntent } from "./questionIntent";

type Comparison = ReturnType<typeof compareMeasurements>;
type Pair = Comparison["pairs"][number];

/** Partition the report's existing slots, never rematch on intent or market. */
export function impactSegments({
  samples,
  target,
  by,
  intentOf,
  comparison,
}: {
  samples: readonly Sample[];
  target: MeasurementTarget;
  by: "market" | "intent";
  intentOf?: (sample: Sample) => string | null | undefined;
  comparison?: Comparison;
}) {
  const groups = new Map<string | null, { samples: Sample[]; pairs: Pair[] }>();
  const add = (sample: Sample, pair?: Pair) => {
    if (sample.question_binding?.purpose === "frozen_evaluation") return;
    const value =
      by === "market" ? sample.conditions.market : intentOf?.(sample);
    const label = value?.trim() || null;
    const key = by === "intent" && label ? questionIntent(label) : label;
    let group = groups.get(key);
    if (!group) {
      group = { samples: [], pairs: [] };
      groups.set(key, group);
    }
    group.samples.push(sample);
    if (pair) group.pairs.push(pair);
  };
  if (comparison) {
    for (const pair of comparison.pairs) add(pair.current, pair);
  } else {
    for (const sample of samples) add(sample);
  }

  const count = (rows: Sample[]) => {
    const { recommended, valid } = recommendationFrequency(
      rows.map((sample) => ({ items: recommendationEvidence(sample) })),
      target,
    );
    return { recommended, valid };
  };
  return Array.from(groups, ([key, { samples, pairs }]) => {
    const current = count(samples);
    const previous = comparison && count(pairs.map((pair) => pair.previous));
    return {
      key,
      samples,
      pairs,
      current,
      previous,
      change:
        previous && current.valid
          ? (100 * (current.recommended - previous.recommended)) / current.valid
          : null,
    };
  });
}
