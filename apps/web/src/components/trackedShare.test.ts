import { expect, it } from "vitest";
import { scenario, simulate } from "../lab/simulate";
import { decodeVerifiedMentions } from "../api/mentions";
import { decodeVerifiedRecommendations } from "../api/recommendations";
import { trackedShare } from "./trackedShare";

const { target, tracked, baseline, suggested } = scenario("product", false);
const before = simulate("product", false, baseline, "normal");
const after = simulate("product", false, suggested, "normal");
const noTones = { positive: 0, negative: 0, neutral: 0, mixed: 0, unknown: 0 };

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
