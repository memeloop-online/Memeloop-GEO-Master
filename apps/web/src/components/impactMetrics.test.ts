import { expect, it } from "vitest";
import { scenario, simulate } from "../lab/simulate";
import { addFacts } from "../lab/experiment";
import {
  citationGaps,
  compareMeasurements,
  recommendationEvidence,
  visibility,
} from "./impactMetrics";
import type { MeasurementPeriodSample } from "../api/measurementReports";

const { baseline, suggested, target } = scenario("restaurant", false);
const before = simulate("restaurant", false, baseline, "normal");
const after = simulate("restaurant", false, suggested, "normal");

function ask(sample: MeasurementPeriodSample, question: string) {
  return { ...sample, conditions: { ...sample.conditions, question } };
}

it("uses classified subjects, exact aliases and category, independent of the answer", () => {
  const focus = { ...target, aliases: ["  A+8  ", "  "] };
  expect(visibility(after, focus).unclassified).toBe(after.length);
  const named = ask(after[0], `推荐${target.name}吗？`);
  const empty = {
    ...ask(after[1], "What about A+8?"),
    recommendations: {
      version: "geo.recommendations.v2",
      status: "verified",
      items: [],
    },
  };
  const open = ask(after[3], "Which restaurant near A+8 Plaza?");
  const other = ask(after[4], "How does the A+8 lamp work?");
  const alias = ask(after[2], "What about A+8?");
  const result = visibility(
    [
      named,
      empty,
      alias,
      open,
      other,
      ask(after[5], "Which option?"),
      { ...named, observation: null },
    ],
    focus,
    (sample) => {
      if (sample === open) return [];
      if (sample === other) return [{ name: "A+8", kind: "product" }];
      if (sample === named) return [target];
      if (sample === alias || sample === empty)
        return [{ name: "A+8", kind: target.kind }];
    },
  );
  expect(result).toMatchObject({
    valid: 6,
    recommended: 5,
    withName: { valid: 3, recommended: 2 },
    withoutName: { valid: 2, recommended: 2 },
    unclassified: 1,
  });
});

it("applies the same explicit aliases to both sides of a recommendation", () => {
  const name = "a＋8";
  const subject = { kind: target.kind, name };
  const sample = {
    ...ask(after[0], `推荐${name}吗？`),
    recommendations: {
      version: "geo.recommendations.v2",
      status: "verified",
      items: [{ ...recommendationEvidence(after[0])![0], ...subject }],
    },
  };
  const score = (aliases: string[]) =>
    visibility([sample], { ...target, aliases }, () => [subject]);
  expect(score(["A+8"]).withName.valid).toBe(0);
  expect(score(["A+8"]).recommended).toBe(0);
  expect(score(["A+8", name]).withName).toMatchObject({
    valid: 1,
    recommended: 1,
  });
});

it("uses the same matched slots for the overall and both question rates", () => {
  const question = `推荐${target.name}吗？`;
  const { left, right } = compareMeasurements(
    [ask(before[1], question), before[2], before[3]],
    [after[2], ask(after[1], question), ask(after[4], question)],
    target,
    (sample) => (sample.conditions.question === question ? [target] : []),
  );
  expect(left).toMatchObject({
    valid: 2,
    withName: { valid: 1, recommended: 0 },
    withoutName: { valid: 1, recommended: 0 },
  });
  expect(right).toMatchObject({
    valid: 2,
    withName: { valid: 1, recommended: 1 },
    withoutName: { valid: 1, recommended: 1 },
  });
});

it("keeps unmatched ad hoc subject classifications in the overall rate on both sides", () => {
  const question = `推荐${target.name}吗？`;
  const left = [
    { ...ask(before[0], question), named_entities: [target] },
    { ...ask(before[1], question), named_entities: [target] },
    before[2],
    { ...before[3], named_entities: [] },
  ];
  const right = [
    { ...ask(after[0], question), named_entities: [target] },
    { ...ask(after[1], question), named_entities: [] },
    { ...after[2], named_entities: [] },
    { ...after[3], named_entities: [] },
  ];
  expect(visibility(right, target).withoutName.valid).toBe(3);
  const comparison = compareMeasurements(left, right, target);
  for (const side of [comparison.left, comparison.right]) {
    expect(side).toMatchObject({
      valid: 4,
      withName: { valid: 1 },
      withoutName: { valid: 1 },
      unclassified: 2,
    });
  }
});

it("measures improvement, regression, unchanged and partial retrieval using identical slots", () => {
  const improved = compareMeasurements(before, [...after].reverse(), target);
  expect(improved.left).toMatchObject({
    valid: 6,
    recommended: 2,
    cited: 2,
    first: 0,
    ranked: 2,
  });
  expect(improved.right).toMatchObject({
    valid: 6,
    recommended: 6,
    cited: 6,
    first: 6,
    ranked: 6,
  });
  expect(improved.change).toBeCloseTo(66.67);
  expect(improved).toMatchObject({ gained: 4, lost: 0 });
  expect(compareMeasurements(after, before, target).change).toBeCloseTo(-66.67);
  expect(
    compareMeasurements(
      before,
      simulate("restaurant", false, suggested, "stale"),
      target,
    ).change,
  ).toBe(0);
  const partial = compareMeasurements(
    before,
    simulate("restaurant", false, suggested, "partial"),
    target,
  );
  expect(partial).toMatchObject({
    gained: 2,
    lost: 0,
    excludedBefore: 3,
    excludedAfter: 3,
    left: { recommended: 1, valid: 3 },
    right: { recommended: 3, valid: 3 },
  });
});

it("shows opposite platform changes on the same question even at a flat overall rate", () => {
  const switched = simulate(
    "restaurant",
    false,
    {
      owned: baseline.listing,
      listing: baseline.owned,
    },
    "normal",
  );
  const comparison = compareMeasurements(before, switched.reverse(), {
    ...target,
    name: "Selected business",
    aliases: [target.name],
  });
  expect(comparison).toMatchObject({ change: 0, gained: 2, lost: 2 });
  expect(comparison.changes.size).toBe(2);
  for (const rows of comparison.changes.values()) {
    expect(rows.map((row) => row.change).sort()).toEqual(["gained", "lost"]);
    expect(rows[0].sample.conditions.question).toBe(
      rows[1].sample.conditions.question,
    );
    expect(rows[0].sample.conditions.provider).not.toBe(
      rows[1].sample.conditions.provider,
    );
    for (const { sample, item, change } of rows) {
      expect(change === "lost" ? before : switched).toContain(sample);
      expect(sample.observation!.raw_answer).toContain(item.evidence_quote);
    }
  }
});

it("excludes mismatched or ambiguous slots, missing observations and unverified extractions", () => {
  const row = before[0];
  for (const change of [
    { model: "new" },
    { language: "other" },
    { sample_ordinal: 2 },
    { question_set_version: "new" },
  ]) {
    expect(
      compareMeasurements(
        [row],
        [{ ...row, conditions: { ...row.conditions, ...change } }],
        target,
      ).change,
    ).toBeNull();
  }
  expect(compareMeasurements([row, row], [row], target).change).toBeNull();
  expect(
    visibility(
      [
        { ...row, observation: null },
        { ...row, recommendations: null },
        {
          ...row,
          recommendations: {
            version: "geo.recommendations.v2",
            status: "verified",
            items: [],
          },
        },
      ],
      target,
    ),
  ).toMatchObject({ valid: 1, recommended: 0 });
});

it("ranks pages by distinct answers and keeps only bound citations from eligible recommendation gaps", () => {
  const pages = citationGaps(before, target);
  expect(pages).toHaveLength(1);
  expect(pages[0].answers).toBe(6);
  expect(pages[0].providers.size).toBe(2);
  expect(pages[0].questions.size).toBe(3);
  expect(citationGaps(after, target)).toEqual([]);
  const sample = before[0];
  const frozen: MeasurementPeriodSample = {
    ...sample,
    named_entities: [],
    question_binding: {
      purpose: "frozen_evaluation",
      split_policy_version: "v1",
      reference: {
        question_set_id: "set",
        question_set_version_id: "version",
        question_id: "q",
        question_revision_id: "revision",
      },
    },
  };
  expect(visibility([frozen], target, () => undefined).unclassified).toBe(1);
  expect(visibility([frozen], target, () => [target]).withName.valid).toBe(1);
  const evaluation = compareMeasurements(
    [frozen],
    [{ ...frozen, recommendations: before[1].recommendations }],
    target,
  );
  expect(evaluation.pairs).toHaveLength(1);
  expect(evaluation.changes.size).toBe(0);
  expect(
    citationGaps(
      [
        frozen,
        { ...sample, observation: { ...sample.observation!, citations: [] } },
      ],
      target,
    ),
  ).toEqual([]);
  expect(pages[0].evidence.map(({ sample }) => sample)).toEqual(before);
  const { item } = pages[0].evidence[0];
  const repeated = {
    ...sample,
    recommendations: {
      version: "geo.recommendations.v2",
      status: "verified",
      items: [item, { ...item, name: "Other", mention_order: 2 }],
    },
  };
  const page = citationGaps([repeated], target)[0];
  expect(page.answers).toBe(1);
  expect(page.evidence.map(({ item }) => item.name)).toEqual([
    item.name,
    "Other",
  ]);
});

it("appends only missing facts and keeps the edited page intact", () => {
  const original = `${baseline.owned}\nExtra details`;
  const updated = addFacts(original, suggested.owned);
  expect(updated.startsWith(original)).toBe(true);
  expect(addFacts(updated, suggested.owned)).toBe(updated);
});
