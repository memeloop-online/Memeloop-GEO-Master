const MAX_ITEMS = 100;
const MAX_BYTES = 64_000;
const keys = ["name", "kind", "description_quote", "stance", "citation_urls"];
const object = (value) =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/**
 * The model identifies entities and attitudes. This boundary checks only
 * structure, exact answer quotes and links already grounded in that answer.
 */
export function groundMentions(value, answer, citations, recommendations) {
  const unverified = {
    version: "geo.mentions.v1",
    status: "unverified",
    coverage: "partial",
    items: [],
  };
  if (
    !object(value) ||
    Object.keys(value).length !== 2 ||
    !["complete", "partial"].includes(value.coverage) ||
    !Array.isArray(value.items)
  )
    return unverified;
  const result = {
    ...unverified,
    status: "verified",
    coverage: value.items.length > MAX_ITEMS ? "partial" : value.coverage,
    items: [],
  };
  const identities = new Set();
  for (const item of value.items.slice(0, MAX_ITEMS)) {
    if (
      !object(item) ||
      Object.keys(item).length !== keys.length ||
      keys.some((key) => !Object.hasOwn(item, key)) ||
      typeof item.name !== "string" ||
      !item.name.trim() ||
      item.name.length > 500 ||
      !["product", "restaurant", "brand", "service", "other"].includes(
        item.kind,
      ) ||
      typeof item.description_quote !== "string" ||
      item.description_quote.length > 8000 ||
      !item.description_quote.includes(item.name) ||
      !answer.includes(item.description_quote) ||
      ![null, "positive", "negative", "mixed", "neutral"].includes(
        item.stance,
      ) ||
      !Array.isArray(item.citation_urls) ||
      item.citation_urls.length > 50 ||
      item.citation_urls.some((url) => !citations.includes(url))
    )
      return unverified;
    const identity = JSON.stringify([item.kind, item.name]);
    if (identities.has(identity)) return unverified;
    identities.add(identity);
    const projected = Object.fromEntries(keys.map((key) => [key, item[key]]));
    if (
      Buffer.byteLength(
        JSON.stringify({ ...result, items: [...result.items, projected] }),
        "utf8",
      ) > MAX_BYTES
    ) {
      result.coverage = "partial";
      break;
    }
    result.items.push(projected);
  }
  // A verified recommendation is also a mention. Do not invent its missing
  // quote or attitude; an inconsistent inventory cannot establish absence.
  if (
    result.coverage === "complete" &&
    recommendations?.status === "verified" &&
    recommendations.items.some(
      (item) =>
        !result.items.some(
          (mention) => mention.kind === item.kind && mention.name === item.name,
        ),
    )
  )
    result.coverage = "partial";
  return result;
}
