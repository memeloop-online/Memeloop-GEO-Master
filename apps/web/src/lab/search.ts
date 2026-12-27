import type { MeasurementPeriodSearchSample } from "../api/measurementReports";
import type { SerpResult } from "../api/serp";
import { scenario, type Draft, type LabCase, type LabMode } from "./simulate";

export function simulateSearch(
  kind: LabCase,
  en: boolean,
  draft: Draft,
  mode: LabMode,
): MeasurementPeriodSearchSample[] {
  const { baseline, target, tracked, questions, facts } = scenario(kind, en);
  const pages = mode === "stale" ? baseline : draft;
  const language = en ? "en" : "zh-CN";
  const owned = `https://owned.example.org/${kind}`;
  const listing = `https://listing.example.org/${kind}`;
  const depth = 2;

  return questions.map((query, index): MeasurementPeriodSearchSample => {
    const id = `lab-search-${kind}-${language}-${index}`;
    const time = new Date(Date.UTC(2026, 0, 1, 0, 5 + index)).toISOString();
    const cohort: MeasurementPeriodSearchSample["cohort"] = {
      measurement_id: id,
      source_key: "lab-search",
      query,
      protocol: {
        query,
        engine: en ? "Sample search" : "模拟搜索",
        surface: "simulation",
        source: "lab-search",
        country: en ? "GB" : "CN",
        city: null,
        language,
        device: "desktop",
        requested_depth: depth,
      },
      target: { kind: "url", url: owned },
      target_rule_version: "geo.serp.target.v1",
      question_binding: null,
      scheduled_at: time,
      created_at: time,
      stored_at: time,
    };
    if (mode === "partial" && index === 2) return { cohort, evidence: null };

    // A fixed two-result index. Each page must match on its own.
    const required = index < 2 ? [facts[index]] : facts;
    const matches = (text: string) => {
      const lines = new Set(text.split("\n").map((line) => line.trim()));
      return [target.name, ...required].every((line) => lines.has(line));
    };
    const results = [
      ...(matches(pages.owned) ? [owned] : []),
      ...(matches(pages.listing) ? [listing] : []),
      `${listing}/alternative`,
      `${owned}/alternative`,
    ]
      .slice(0, depth)
      .map((url, i): SerpResult => ({
        kind: "organic",
        raw_kind: "organic",
        raw_url: url,
        normalized_url: url,
        host: new URL(url).hostname,
        title: url.endsWith("/alternative") ? tracked[1].name : target.name,
        page: 1,
        position: i + 1,
        organic_rank: i + 1,
        absolute_position: i + 1,
        locator: `/results/${i}`,
      }));
    const rank = results.find(
      (row) => row.normalized_url === owned,
    )?.organic_rank;
    return {
      cohort,
      evidence: {
        evidence_time: time,
        evidence_time_basis: "provider_observed_at",
        raw_stored_at: time,
        observation_stored_at: time,
        target_match: rank
          ? { status: "hit", organic_ranks: [rank] }
          : { status: "not_found_within_depth", covered_depth: depth },
        observation: {
          measurement_id: id,
          observation_id: `${id}-observation`,
          attempt_id: `${id}-attempt`,
          raw_evidence_id: "",
          raw_sha256: "",
          parser_version: "lab-search-v1",
          provider_observed_at: time,
          received_at: time,
          analyzed_at: time,
          status: "observed",
          actual_conditions: {},
          coverage: {
            requested_depth: depth,
            observed_organic_depth: results.length,
            pages_received: 1,
            completion: "requested_depth",
            truncated: false,
          },
          results,
          source_limitations: [],
        },
      },
    };
  });
}
