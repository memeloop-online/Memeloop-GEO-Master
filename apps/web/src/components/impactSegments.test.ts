import { expect, it } from "vitest";
import { scenario, simulate } from "../lab/simulate";
import { compareMeasurements } from "./impactMetrics";
import { impactSegments } from "./impactSegments";

const { baseline, target } = scenario("restaurant", false);
const [hit, miss] = simulate("restaurant", false, baseline, "normal");
const binding = (id: string) => ({
  purpose: "optimization" as const,
  split_policy_version: "v1",
  reference: {
    question_set_id: "set",
    question_set_version_id: "version",
    question_id: id,
    question_revision_id: id,
  },
});
const heldOut = {
  ...hit,
  question_binding: {
    ...binding("reserved"),
    purpose: "frozen_evaluation" as const,
  },
};

it("keeps a missing platform separate from a change of surface and a held-out question", () => {
  const api = { ...hit, conditions: { ...hit.conditions, surface: "api" } };
  const missing = { ...miss, observation: null };
  const samples = [hit, missing, heldOut];
  const baseline = [hit, miss, api, heldOut];
  const comparison = compareMeasurements(baseline, samples, target);
  const groups = impactSegments({
    samples,
    baseline,
    comparison,
    target,
    by: "platform",
  });
  expect(groups).toHaveLength(3);
  expect(groups[0].samples).toEqual([hit]);
  expect(groups[1]).toMatchObject({
    missing: 1,
    gaps: [
      { sample: missing, status: "sampleMissing" },
      { sample: miss, status: "baselineGap" },
    ],
    current: { valid: 0 },
    change: null,
  });
  expect(groups[2]).toMatchObject({
    missing: 0,
    gaps: [{ sample: api, status: "baselineGap" }],
    change: null,
  });
});

it("counts verified empty answers but not missing, unverified or evaluation answers", () => {
  const empty = {
    ...miss,
    recommendations: {
      version: "geo.recommendations.v2",
      status: "verified",
      items: [],
    },
  };
  const samples = [
    hit,
    empty,
    heldOut,
    { ...hit, recommendations: null },
    {
      ...hit,
      observation: null,
      conditions: { ...hit.conditions, market: "GB" },
    },
  ];
  const rows = impactSegments({ samples, target, by: "market" });
  expect(rows).toMatchObject([
    { key: "CN", current: { recommended: 1, valid: 2 }, change: null },
    { key: "GB", current: { recommended: 0, valid: 0 }, change: null },
  ]);
  expect(rows[0].samples).not.toContain(heldOut);
  expect(rows[0].previous).toBeUndefined();
});

it("uses saved intent for identical wording and leaves unresolved questions separate", () => {
  const first = { ...hit, question_binding: binding("a") };
  const second = { ...miss, question_binding: binding("b") };
  const intents = new Map([
    ["a", "compare"],
    ["b", "purchase"],
  ]);
  const rows = impactSegments({
    samples: [first, second, miss, heldOut],
    target,
    by: "intent",
    intentOf: ({ question_binding }) =>
      intents.get(question_binding?.reference.question_revision_id ?? ""),
  });
  expect(rows.map(({ key, samples }) => [key, samples])).toEqual([
    ["comparison", [first]],
    ["purchase", [second]],
    [null, [miss]],
  ]);
});

it.each([
  ["compare", "comparison"],
  ["explore", "discovery"],
])(
  "groups equivalent %s labels and preserves custom intent text",
  (verb, intent) => {
    const labels = new Map([
      [hit, verb],
      [miss, intent],
    ]);
    const rows = impactSegments({
      samples: [hit, miss, { ...hit }],
      target,
      by: "intent",
      intentOf: (sample) => labels.get(sample) ?? "Store hours",
    });
    expect(rows.map(({ key, current }) => [key, current.valid])).toEqual([
      [intent, 2],
      ["Store hours", 1],
    ]);
  },
);

it("keeps opposite market changes and their exact pairs when the total is flat", () => {
  const uk = { ...miss, conditions: { ...miss.conditions, market: "GB" } };
  const samples = [
    { ...uk, recommendations: hit.recommendations },
    { ...hit, recommendations: miss.recommendations },
    heldOut,
    miss,
  ];
  const comparison = compareMeasurements([hit, uk, heldOut], samples, target);
  expect(comparison.change).toBe(0);
  const rows = impactSegments({ samples, comparison, target, by: "market" });
  expect(rows).toMatchObject([
    {
      key: "GB",
      previous: { recommended: 0, valid: 1 },
      current: { recommended: 1, valid: 1 },
      change: 100,
    },
    {
      key: "CN",
      previous: { recommended: 1, valid: 1 },
      current: { recommended: 0, valid: 1 },
      change: -100,
    },
  ]);
  expect(rows[0].pairs[0]).toBe(comparison.pairs[0]);
  expect(rows[1].samples).toEqual([samples[1]]);
  expect(
    impactSegments({
      samples,
      comparison: compareMeasurements([], samples, target),
      target,
      by: "market",
    }),
  ).toEqual([]);
});
