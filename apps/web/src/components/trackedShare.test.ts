import { expect, it } from "vitest";
import { scenario, simulate } from "../lab/simulate";
import { decodeVerifiedRecommendations } from "../api/recommendations";
import { trackedShare } from "./trackedShare";

const { target, tracked, baseline, suggested } = scenario("product", false);
const before = simulate("product", false, baseline, "normal");
const after = simulate("product", false, suggested, "normal");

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

it("compares only paired complete mentions, retaining partial descriptions as evidence", () => {
  const row = after[0];
  const mentions = { ...(row.mentions as object), coverage: "partial" };
  const partial = [{ ...row, mentions }, ...after.slice(1)];
  const current = trackedShare(tracked, partial, before);
  const previous = trackedShare(tracked, before, partial);
  expect(current).toMatchObject({ total: 12, answers: 6, complete: 5 });
  expect(previous).toMatchObject({ total: 8, answers: 6, complete: 5 });
  expect(current.rows[0]).toMatchObject({ mentions: 5, picks: 6 });
  expect(current.rows[0].examples).toHaveLength(6);
  expect(previous.rows[0]).toMatchObject({ mentions: 3, picks: 2 });
});
