import { expect, it } from "vitest";
import { scenario, simulate } from "../lab/simulate";
import { addFacts } from "../lab/experiment";
import { citationGaps, compareMeasurements, visibility } from "./impactMetrics";
import type { MeasurementPeriodSample } from "../api/measurementReports";

const { baseline, suggested, target } = scenario("restaurant", false);
const before = simulate("restaurant", false, baseline, "normal");
const after = simulate("restaurant", false, suggested, "normal");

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
    excludedBefore: 3,
    excludedAfter: 3,
    left: { recommended: 1, valid: 3 },
    right: { recommended: 3, valid: 3 },
  });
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
  expect(
    citationGaps(
      [
        frozen,
        { ...sample, observation: { ...sample.observation!, citations: [] } },
      ],
      target,
    ),
  ).toEqual([]);
  const item = pages[0].item;
  const repeated = {
    ...sample,
    recommendations: {
      version: "geo.recommendations.v2",
      status: "verified",
      items: [item, item],
    },
  };
  expect(citationGaps([repeated], target)[0].answers).toBe(1);
});

it("appends only missing facts and keeps the edited page intact", () => {
  const original = `${baseline.owned}\nExtra details`;
  const updated = addFacts(original, suggested.owned);
  expect(updated.startsWith(original)).toBe(true);
  expect(addFacts(updated, suggested.owned)).toBe(updated);
});
