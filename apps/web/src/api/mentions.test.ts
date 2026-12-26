import { describe, expect, it } from "vitest";
import { decodeVerifiedMentions } from "./mentions";

const item = {
  name: "Sample shop",
  kind: "restaurant",
  description_quote: "Sample shop is quiet.",
  stance: "positive",
  citation_urls: ["https://example.org/shop"],
};
const result = {
  version: "geo.mentions.v1",
  status: "verified",
  coverage: "complete",
  items: [item],
};
describe("current verified mentions", () => {
  it.each(["complete", "partial"])(
    "preserves %s coverage and original semantic fields",
    (coverage) => {
      expect(decodeVerifiedMentions({ ...result, coverage })).toEqual({
        coverage,
        items: [item],
      });
      expect(
        decodeVerifiedMentions({ ...result, coverage, items: [] }),
      ).toEqual({ coverage, items: [] });
    },
  );
  it.each([
    null,
    {},
    [],
    { ...result, version: "old" },
    { ...result, status: "unverified" },
    { ...result, coverage: undefined },
    { ...result, coverage: "unknown" },
    { ...result, items: [{ ...item, stance: "recommended" }] },
    { ...result, items: [{ ...item, kind: "shop" }] },
    { ...result, items: [{ ...item, description_quote: "" }] },
    { ...result, items: [{ ...item, citation_urls: [3] }] },
    { ...result, items: [{ ...item, stance: undefined }] },
  ])("does not promote an invalid extraction to absence: %j", (value) => {
    expect(decodeVerifiedMentions(value)).toBeNull();
  });
  it.each(["positive", "negative", "mixed", "neutral", null])(
    "keeps model-provided stance %j without deriving recommendation",
    (stance) => {
      expect(
        decodeVerifiedMentions({ ...result, items: [{ ...item, stance }] })
          ?.items[0].stance,
      ).toBe(stance);
    },
  );
});
