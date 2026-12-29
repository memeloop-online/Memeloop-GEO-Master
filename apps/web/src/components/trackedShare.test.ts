import { expect, it } from "vitest";
import { scenario, simulate } from "../lab/simulate";
import { decodeVerifiedMentions } from "../api/mentions";
import { decodeVerifiedRecommendations } from "../api/recommendations";
import { recurringFeedback, trackedShare } from "./trackedShare";

const { target, tracked, baseline, suggested } = scenario("product", false);
const before = simulate("product", false, baseline, "normal");
const after = simulate("product", false, suggested, "normal");
const noTones = { positive: 0, negative: 0, neutral: 0, mixed: 0, unknown: 0 };

it("compares the same object's verified wording, independent of ranks, order and duplicate quotes", () => {
  const previous = before[3];
  const current = after[3];
  const first = decodeVerifiedMentions(previous.mentions)!.items.find(
    (item) => item.name === target.name,
  )!;
  const next = decodeVerifiedMentions(current.mentions)!.items.find(
    (item) => item.name === target.name,
  )!;
  const alias = { ...next, name: "Lamp" };
  const result = (items: (typeof first)[], coverage = "complete") =>
    trackedShare(
      [{ ...target, aliases: ["Lamp"] }],
      [
        {
          ...current,
          recommendations: null,
          mentions: { ...(current.mentions as object), items, coverage },
        },
      ],
      [previous],
    ).rows[0].examples[0];
  expect(result([alias]).earlier).toEqual([first]);
  expect(result([alias], "partial").earlier).toBeUndefined();
  expect(result([first, first]).earlier).toBeUndefined();
  expect(result([{ ...first, name: "Other" }])).toBeUndefined();
  const row = (items: (typeof first)[]) => ({
    ...current,
    mentions: { ...(current.mentions as object), items },
  });
  expect(
    trackedShare([target], [row([next, first])], [row([first, next])]).rows[0]
      .examples[0].earlier,
  ).toBeUndefined();
});

it("distinguishes independent questions and platforms from repeats and incomplete evidence", () => {
  const rows = trackedShare(tracked, before).rows[0].examples;
  const [a, b] = rows.filter((row) => row.tone === "mixed");
  const extra = {
    ...a,
    sample: {
      ...a.sample,
      conditions: { ...a.sample.conditions, question: "Second question" },
    },
  };
  const reserved = {
    ...b,
    sample: {
      ...b.sample,
      question_binding: {
        purpose: "frozen_evaluation" as const,
        split_policy_version: "v1",
        reference: {
          question_set_id: "set",
          question_set_version_id: "version",
          question_id: "id",
          question_revision_id: "revision",
        },
      },
    },
  };
  expect(
    recurringFeedback([a, a, { ...b, covered: false }, reserved, extra]),
  ).toEqual([]);
  const [intent] = recurringFeedback([a, extra], (sample) =>
    sample === a.sample ? "compare" : "comparison",
  );
  expect(intent.intent).toBe("comparison");
  expect(intent.questions.size).toBe(2);
  expect(intent.providers.size).toBe(1);
  const [concern] = recurringFeedback(rows);
  expect(concern.answers).toEqual([a, b]);
  expect(concern.questions.size).toBe(1);
  expect(concern.providers.size).toBe(2);
  const evaluate = (
    draft: typeof baseline,
    mode: "normal" | "partial" | "stale",
  ) =>
    recurringFeedback(
      trackedShare(tracked, simulate("product", false, draft, mode), before)
        .rows[0].examples,
    ).map((group) => group.kind);
  expect(evaluate(suggested, "normal")).toEqual(["strengths"]);
  expect(evaluate(suggested, "partial")).toEqual([]);
  expect(evaluate(suggested, "stale")).toEqual(["concerns"]);
});

it("counts a target once per answer, with a fixed peer set and separate mention coverage", () => {
  const focus = { ...target, aliases: ["Lantern"] };
  const row = after[0];
  const [item] = decodeVerifiedRecommendations(row.recommendations)!;
  const duplicate = { ...item, name: "Lantern" };
  const external = { ...item, name: "Separate product" };
  const answer = {
    ...row,
    recommendations: {
      version: "geo.recommendations.v2",
      status: "verified",
      items: [item, duplicate, external, { ...item, kind: "brand" }],
    },
  };
  const result = trackedShare(
    [focus, tracked[1]],
    [
      answer,
      { ...answer, observation: null },
      {
        ...answer,
        recommendations: {
          version: "geo.recommendations.v2",
          status: "verified",
          items: [],
        },
      },
      { ...answer, recommendations: null },
    ],
  );
  expect(result).toMatchObject({ total: 1, answers: 2, complete: 3 });
  expect(result.rows).toMatchObject([
    { picks: 1, mentions: 3 },
    { picks: 0, mentions: 3 },
  ]);
});

it.each([
  { stances: ["positive", "positive", "positive"], tone: "positive" },
  { stances: ["neutral", "positive", null], tone: "positive" },
  { stances: [null, "negative", "neutral"], tone: "negative" },
  { stances: ["neutral", null], tone: "neutral" },
  { stances: [null, null], tone: "unknown" },
  { stances: ["positive", "negative"], tone: "mixed" },
  { stances: ["mixed", "positive"], tone: "mixed" },
])(
  "counts $stances across a name and alias as one $tone vote",
  ({ stances, tone }) => {
    const row = after[0];
    const [item] = decodeVerifiedMentions(row.mentions)!.items;
    const items = stances.map((stance, i) => ({
      ...item,
      name: i === 1 ? "Lantern" : item.name,
      stance,
    }));
    const mentions = { ...(row.mentions as object), items };
    const result = trackedShare(
      [{ ...target, aliases: ["Lantern"] }, tracked[1]],
      [{ ...row, recommendations: null, mentions }],
    );
    expect(result).toMatchObject({
      answers: 0,
      total: 0,
      complete: 1,
      rows: [
        { mentions: 1, tones: { ...noTones, [tone]: 1 } },
        { mentions: 0, tones: noTones },
      ],
    });
  },
);

it("compares only paired complete mentions, retaining partial descriptions as evidence", () => {
  const row = after[0];
  const mentions = { ...(row.mentions as object), coverage: "partial" };
  const partial = [{ ...row, mentions }, ...after.slice(1)];
  const current = trackedShare(tracked, partial, before);
  const previous = trackedShare(tracked, before, partial);
  expect(current).toMatchObject({ total: 12, answers: 6, complete: 5 });
  expect(previous).toMatchObject({ total: 8, answers: 6, complete: 5 });
  expect(current.rows[0]).toMatchObject({ mentions: 5, picks: 6 });
  expect(previous.rows[0]).toMatchObject({ mentions: 3, picks: 2 });
  for (const { tones, mentions } of [...current.rows, ...previous.rows]) {
    expect(Object.values(tones).reduce((a, b) => a + b, 0)).toBe(mentions);
  }
  expect(current.rows[0].examples).toHaveLength(6);
  expect(current.rows[0].examples[0]).toMatchObject({
    covered: false,
    items: [decodeVerifiedMentions(row.mentions)!.items[0]],
  });
});
