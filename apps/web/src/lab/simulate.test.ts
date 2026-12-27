import { expect, it } from "vitest";
import { decodeVerifiedRecommendations } from "../api/recommendations";
import { comparisonKey } from "../components/recommendationComparison";
import { scenario, simulate, type Draft, type LabMode } from "./simulate";

for (const kind of ["restaurant", "product"] as const) {
  it.each([false, true])(`${kind}: paired evidence (en=%s)`, (en) => {
    const { baseline, suggested, target, facts } = scenario(kind, en);
    const run = (draft: Draft, mode: LabMode = "normal") =>
      simulate(kind, en, draft, mode);
    const before = run(baseline);
    const after = run(suggested);
    const rank = (sample: (typeof before)[number]) =>
      decodeVerifiedRecommendations(sample.recommendations)?.find(
        (item) => item.name === target.name,
      )?.rank;
    for (const { conditions } of before)
      expect(conditions.question).not.toContain(target.name);
    expect(new Set(before.map((s) => s.conditions.model)).size).toBe(2);
    expect(new Set(before.map((s) => s.target_id)).size).toBe(6);
    expect(before.map(rank).filter(Boolean)).toEqual([2, 2]);
    expect(after.map(rank)).toEqual([1, 1, 1, 1, 1, 1]);
    for (const page of ["owned", "listing"] as const) {
      const only = run({ owned: "", listing: "", [page]: suggested[page] });
      const models = only.filter(rank);
      expect(models.map(rank)).toEqual([2, 2, 2]);
      expect(new Set(models.map((s) => s.conditions.model)).size).toBe(1);
    }
    const removed = suggested.owned.replace(facts[0], "");
    expect(run({ ...suggested, owned: removed }).filter(rank)).toHaveLength(4);

    const negated = facts.map((fact) => (en ? `not ${fact}` : `没${fact}`));
    const anonymous = facts.join("\n");
    const denied = [target.name, ...negated].join("\n");
    expect(run({ owned: anonymous, listing: denied }).filter(rank)).toEqual([]);
    const padded = `  ${target.name} \n\n  ${facts.join(" \r\n  ")}  `;
    expect(run({ owned: padded, listing: padded })).toEqual(after);

    for (const [i, sample] of after.entries()) {
      expect(sample.observed_live).toBe(false);
      expect(sample.target_id).toBe(before[i].target_id);
      expect(sample.comparison_key).toBe(comparisonKey(before[i].conditions));
      const items = decodeVerifiedRecommendations(sample.recommendations)!;
      expect(items[0].citation_urls).toEqual([
        `https://owned.example.org/${kind}`,
        `https://listing.example.org/${kind}`,
      ]);
      expect(sample.observation?.citations).toEqual(
        items.flatMap((item) => item.citation_urls),
      );
      for (const item of items) {
        expect(sample.observation?.raw_answer).toContain(item.evidence_quote);
        expect(item.evidence_quote).toContain(`${item.rank}. ${item.name}`);
        expect(item.evidence_quote).toContain(item.reason);
      }
    }
    expect(run(suggested)).toEqual(after);
    expect(run(suggested, "stale")).toEqual(before);
    const partial = run(suggested, "partial");
    expect(partial.filter((s) => s.observation)).toEqual(
      after.filter((s) => s.conditions.model === after[0].conditions.model),
    );
    const missing = partial.filter((s) => s.observation === null);
    expect(missing).toHaveLength(3);
    for (const sample of missing) {
      expect(sample.observed_live).toBe(false);
      expect(sample.recommendations).toBeUndefined();
    }
  });
}
