import { expect, it } from "vitest";
import { decodeVerifiedRecommendations } from "../api/recommendations";
import { decodeVerifiedMentions } from "../api/mentions";
import { comparisonKey } from "../components/recommendationComparison";
import { compareMeasurements } from "../components/impactMetrics";
import { scenario, simulate, type Draft, type LabMode } from "./simulate";
import { correctListing, runExperiment } from "./experiment";

for (const kind of ["restaurant", "product"] as const) {
  it.each([false, true])(
    `${kind}: isolates each page using the same retrieval and sample coverage (en=%s)`,
    (en) => {
      const { suggested, baseline } = scenario(kind, en);
      const run = (mode: LabMode, draft: Draft = suggested) =>
        runExperiment({ kind, en, mode, draft });
      const outcomes = (mode: LabMode) => {
        const { before, after, controls, target } = run(mode);
        return [controls!.owned, controls!.listing, after!].map((samples) => {
          const { left, right, gained, lost } = compareMeasurements(
            before,
            samples,
            target,
          );
          return [
            left.recommended,
            right.recommended,
            right.valid,
            gained,
            lost,
          ];
        });
      };
      expect(outcomes("normal")).toEqual([
        [2, 4, 6, 2, 0],
        [2, 4, 6, 2, 0],
        [2, 6, 6, 4, 0],
      ]);
      expect(outcomes("partial")).toEqual([
        [1, 3, 3, 2, 0],
        [1, 1, 3, 0, 0],
        [1, 3, 3, 2, 0],
      ]);
      expect(outcomes("stale")).toEqual(Array(3).fill([2, 2, 6, 0, 0]));
      expect(
        run("normal", { ...baseline, listing: suggested.listing }).controls,
      ).toBeUndefined();
      const { before, controls, target } = run("normal", {
        owned: "",
        listing: suggested.listing,
      });
      expect(compareMeasurements(before, controls!.owned, target).lost).toBe(1);
    },
  );

  it.each([false, true])(
    `${kind}: isolates listing accuracy from recommendation rate (en=%s)`,
    (en) => {
      const { reference, baseline } = scenario(kind, en);
      const check = (listing: string, mode: LabMode = "normal") => {
        const run = runExperiment({
          kind,
          en,
          mode,
          draft: { ...baseline, listing },
        });
        const original = run.before.find((sample) => sample.listingCheck)!;
        const current = run.after!.find(
          (sample) => sample.target_id === original.target_id,
        )!;
        expect(original.listingCheck?.status).toBe("conflict");
        expect(original.listingCheck?.quote).toContain(reference.previous);
        if (current.listingCheck?.quote)
          expect(current.observation?.raw_answer).toContain(
            current.listingCheck.quote,
          );
        return current.listingCheck!;
      };
      const both = `${baseline.listing}\n${reference.current}`;
      const corrected = correctListing(baseline.listing, reference);
      expect(correctListing(both, reference)).toBe(corrected);
      expect(check(both).status).toBe("conflict");
      expect(check(corrected).status).toBe("consistent");
      expect(check(corrected).quote).toContain(reference.current);
      expect(check(corrected, "stale").status).toBe("conflict");
      expect(check(corrected, "partial").status).toBe("missing");
      expect(check(corrected.replace(reference.current, "")).status).toBe(
        "unknown",
      );
      expect(check(reference.current).status).toBe("unknown");
      const ranks = (listing: string) =>
        simulate(kind, en, { ...baseline, listing }, "normal").map((sample) =>
          decodeVerifiedRecommendations(sample.recommendations)?.map((item) => [
            item.name,
            item.rank,
          ]),
        );
      expect(ranks(corrected)).toEqual(ranks(baseline.listing));
    },
  );

  it.each([false, true])(`${kind}: paired evidence (en=%s)`, (en) => {
    const { baseline, suggested, target, facts } = scenario(kind, en);
    const run = (draft: Draft, mode: LabMode = "normal") =>
      simulate(kind, en, draft, mode);
    const before = run(baseline);
    const after = run(suggested);
    for (const row of [...before, ...after]) {
      for (const item of decodeVerifiedMentions(row.mentions)!.items)
        expect(row.observation?.raw_answer).toContain(item.description_quote);
    }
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
    const pad = (text: string) => `  ${text.split("\n").join(" \r\n\n  ")}  `;
    expect(
      run({ owned: pad(suggested.owned), listing: pad(suggested.listing) }),
    ).toEqual(after);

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
