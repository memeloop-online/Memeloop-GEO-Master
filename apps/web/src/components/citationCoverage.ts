import type { MeasurementPeriodSample as Sample } from "../api/measurementReports";
import { isMeasurementFocus } from "../api/measurementFocus";
import type { MeasurementTarget } from "../api/projects";
import { recommendationEvidence } from "./impactMetrics";

interface Citation {
  sample: Sample;
  quote: string;
}

export interface PageCoverage {
  url: string;
  current: Set<string>;
  previous: Set<string>;
  gained: Citation[];
  lost: Citation[];
  retained: Citation[];
}

function citations(sample: Sample, target: MeasurementTarget) {
  const pages = new Map<string, Citation>();
  for (const item of recommendationEvidence(sample) ?? []) {
    if (!isMeasurementFocus(item, [target])) continue;
    for (const url of item.citation_urls)
      pages.set(url, { sample, quote: item.evidence_quote });
  }
  return pages;
}

/** Compare the same question and sampling slot, even when the totals stay equal. */
export function citationCoverage(
  pairs: { previous: Sample; current: Sample }[],
  target: MeasurementTarget,
) {
  const pages = new Map<string, PageCoverage>();
  for (const { previous, current } of pairs) {
    if (current.question_binding?.purpose === "frozen_evaluation") continue;
    const before = citations(previous, target);
    const after = citations(current, target);
    for (const url of new Set([...before.keys(), ...after.keys()])) {
      const page: PageCoverage = pages.get(url) ?? {
        url,
        previous: new Set(),
        current: new Set(),
        gained: [],
        lost: [],
        retained: [],
      };
      const left = before.get(url);
      const right = after.get(url);
      if (left) page.previous.add(previous.conditions.question);
      if (right) {
        page.current.add(current.conditions.question);
        (left ? page.retained : page.gained).push(right);
      } else if (left) page.lost.push(left);
      pages.set(url, page);
    }
  }
  return [...pages.values()].sort(
    (a, b) =>
      b.lost.length - a.lost.length ||
      b.gained.length - a.gained.length ||
      b.current.size - a.current.size ||
      a.url.localeCompare(b.url),
  );
}
