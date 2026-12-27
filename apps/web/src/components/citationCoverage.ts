import type { MeasurementPeriodSample as Sample } from "../api/measurementReports";
import { isMeasurementFocus } from "../api/measurementFocus";
import type { MeasurementTarget } from "../api/projects";
import { recommendationEvidence } from "./impactMetrics";

interface Citation {
  slot: number;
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

function citations(sample: Sample, target: MeasurementTarget, slot: number) {
  const pages = new Map<string, Citation>();
  for (const item of recommendationEvidence(sample) ?? []) {
    if (!isMeasurementFocus(item, [target])) continue;
    for (const url of item.citation_urls)
      pages.set(url, { slot, sample, quote: item.evidence_quote });
  }
  return pages;
}

/** Compare the same question and sampling slot, even when the totals stay equal. */
export function citationCoverage(
  pairs: { previous: Sample; current: Sample }[],
  target: MeasurementTarget,
) {
  const pages = new Map<string, PageCoverage>();
  for (const [slot, { previous, current }] of pairs.entries()) {
    if (current.question_binding?.purpose === "frozen_evaluation") continue;
    const before = citations(previous, target, slot);
    const after = citations(current, target, slot);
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

/** A different article on the same site can keep the same answer slot. */
export function citationSites(pages: PageCoverage[]) {
  const sites = new Map<string, PageCoverage[]>();
  for (const page of pages) {
    const host = new URL(page.url).hostname;
    if (!sites.has(host)) sites.set(host, []);
    sites.get(host)!.push(page);
  }
  return [...sites]
    .map(([host, entries]) => {
      const before = new Set<number>();
      const after = new Set<number>();
      const previous = new Set<string>();
      const current = new Set<string>();
      for (const page of entries) {
        for (const question of page.previous) previous.add(question);
        for (const question of page.current) current.add(question);
        for (const { slot } of page.lost) before.add(slot);
        for (const { slot } of page.gained) after.add(slot);
        for (const { slot } of page.retained) {
          before.add(slot);
          after.add(slot);
        }
      }
      let retained = 0;
      for (const slot of after) if (before.has(slot)) retained++;
      return {
        host,
        pages: entries,
        previous: previous.size,
        current: current.size,
        lost: before.size - retained,
        gained: after.size - retained,
        retained,
      };
    })
    .sort(
      (a, b) =>
        b.lost - a.lost ||
        b.gained - a.gained ||
        b.current - a.current ||
        a.host.localeCompare(b.host),
    );
}
