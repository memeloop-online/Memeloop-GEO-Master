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
export type Breakdown = "market" | "intent" | "platform";

function gapStatus(sample: Sample, before: boolean) {
  if (!sample.observation?.raw_answer.trim())
    return before ? "baselineMissing" : "sampleMissing";
  if (!recommendationEvidence(sample))
    return before ? "baselinePending" : "segmentPending";
  return before ? "baselineGap" : "currentGap";
}

/** Partition the report's existing slots without re-matching individual groups. */
export function impactSegments({
  samples,
  baseline,
  target,
  by,
  intentOf,
  comparison,
}: {
  samples: readonly Sample[];
  baseline?: readonly Sample[];
  target: MeasurementTarget;
  by: Breakdown;
  intentOf?: (sample: Sample) => string | null | undefined;
  comparison?: Comparison;
}) {
  const groups = new Map<
    string | null,
    {
      samples: Sample[];
      pairs: Pair[];
      unpaired: Sample[];
      baselineOnly: Sample[];
    }
  >();
  const groupFor = (sample: Sample) => {
    const { provider, surface, market } = sample.conditions;
    const key =
      by === "platform"
        ? JSON.stringify([provider, surface])
        : by === "market"
          ? market.trim() || null
          : questionIntent(intentOf?.(sample)?.trim() || "") || null;
    let group = groups.get(key);
    if (!group) {
      group = { samples: [], pairs: [], unpaired: [], baselineOnly: [] };
      groups.set(key, group);
    }
    return group;
  };
  const routine = (sample: Sample) =>
    sample.question_binding?.purpose !== "frozen_evaluation";
  if (comparison) {
    for (const pair of comparison.pairs) {
      if (!routine(pair.current)) continue;
      const group = groupFor(pair.current);
      group.samples.push(pair.current);
      group.pairs.push(pair);
    }
    if (by === "platform") {
      const current = new Set(comparison.pairs.map((pair) => pair.current));
      const previous = new Set(comparison.pairs.map((pair) => pair.previous));
      for (const sample of samples)
        if (routine(sample) && !current.has(sample))
          groupFor(sample).unpaired.push(sample);
      for (const sample of baseline ?? [])
        if (routine(sample) && !previous.has(sample))
          groupFor(sample).baselineOnly.push(sample);
    }
  } else {
    for (const sample of samples)
      if (routine(sample)) groupFor(sample).samples.push(sample);
  }

  const count = (rows: Sample[]) => {
    const { recommended, valid } = recommendationFrequency(
      rows.map((sample) => ({ items: recommendationEvidence(sample) })),
      target,
    );
    return { recommended, valid };
  };
  return Array.from(
    groups,
    ([key, { samples, pairs, unpaired, baselineOnly }]) => {
      const current = count(samples);
      const previous = comparison && count(pairs.map((pair) => pair.previous));
      const gaps = [
        ...unpaired.map((sample) => ({
          sample,
          status: gapStatus(sample, false),
        })),
        ...baselineOnly.map((sample) => ({
          sample,
          status: gapStatus(sample, true),
        })),
      ];
      return {
        key,
        samples,
        pairs,
        gaps,
        missing: comparison
          ? gaps.filter((gap) => gap.status === "sampleMissing").length
          : samples.filter((row) => !row.observation?.raw_answer.trim()).length,
        baselineMissing: gaps.filter((gap) => gap.status === "baselineMissing")
          .length,
        current,
        previous,
        change:
          previous && current.valid
            ? (100 * (current.recommended - previous.recommended)) /
              current.valid
            : null,
      };
    },
  );
}
