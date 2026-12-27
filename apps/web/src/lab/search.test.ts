// @vitest-environment node
import { expect, it } from "vitest";
import { simulateSearch } from "./search";
import { scenario } from "./simulate";

for (const kind of ["restaurant", "product"] as const) {
  it.each([false, true])(`${kind}: independent search (en=%s)`, (en) => {
    const { baseline, suggested, questions } = scenario(kind, en);
    const before = simulateSearch(kind, en, baseline, "normal");
    const after = simulateSearch(kind, en, suggested, "normal");
    const owned = `https://owned.example.org/${kind}`;
    const listing = `https://listing.example.org/${kind}`;
    const urls = (sample: (typeof before)[number]) =>
      sample.evidence?.observation.results.map((row) => row.normalized_url);
    expect(before.map((s) => s.cohort.query)).toEqual(questions);
    expect(new Set(before.map((s) => s.evidence?.evidence_time)).size).toBe(
      questions.length,
    );
    expect(before.map(urls)).toEqual([
      [owned, `${listing}/alternative`],
      [listing, `${listing}/alternative`],
      [`${listing}/alternative`, `${owned}/alternative`],
    ]);
    expect(before[1].evidence?.target_match).toEqual({
      status: "not_found_within_depth",
      covered_depth: 2,
    });
    for (const sample of after) {
      const { cohort, evidence } = sample;
      expect(cohort.protocol.query).toBe(cohort.query);
      expect(cohort.protocol.language).toBe(en ? "en" : "zh-CN");
      expect(cohort.target).toEqual({ kind: "url", url: owned });
      expect(evidence?.observation.measurement_id).toBe(cohort.measurement_id);
      expect(evidence?.target_match).toEqual({
        status: "hit",
        organic_ranks: [1],
      });
      expect(urls(sample)).toEqual([owned, listing]);
      expect(
        evidence?.observation.results.map((row) => row.organic_rank),
      ).toEqual([1, 2]);
    }
    expect(simulateSearch(kind, en, suggested, "stale")).toEqual(before);
    const partial = simulateSearch(kind, en, suggested, "partial");
    expect(partial).toEqual([
      after[0],
      after[1],
      { ...after[2], evidence: null },
    ]);
  });
}

it("requires the name and complete fact lines on the same page", () => {
  const { target, facts, suggested } = scenario("restaurant", true);
  const sample = (owned: string, listing: string) =>
    simulateSearch("restaurant", true, { owned, listing }, "normal");
  expect(sample(facts.join("\n"), `${target.name}\nnot ${facts[0]}`)).toEqual(
    sample("", ""),
  );
  const padded = `  ${target.name} \r\n  ${facts.join(" \n ")}  `;
  expect(sample(padded, "")).toEqual(sample(suggested.owned, ""));
});
