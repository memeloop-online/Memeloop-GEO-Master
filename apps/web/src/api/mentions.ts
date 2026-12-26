import type { RecommendationItem } from "./recommendations";

export interface MentionItem {
  name: string;
  kind: RecommendationItem["kind"];
  description_quote: string;
  stance: "positive" | "negative" | "mixed" | "neutral" | null;
  citation_urls: string[];
}

export interface VerifiedMentions {
  coverage: "complete" | "partial";
  items: MentionItem[];
}

/** Read only the current source-grounded extraction, never infer mentions from prose. */
export function decodeVerifiedMentions(
  value: unknown,
): VerifiedMentions | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const result = value as Record<string, unknown>;
  if (
    result.version !== "geo.mentions.v1" ||
    result.status !== "verified" ||
    !["complete", "partial"].includes(result.coverage as string) ||
    !Array.isArray(result.items)
  )
    return null;
  if (
    !result.items.every((value) => {
      if (!value || typeof value !== "object" || Array.isArray(value))
        return false;
      const item = value as Record<string, unknown>;
      return (
        typeof item.name === "string" &&
        item.name.trim().length > 0 &&
        ["product", "restaurant", "brand", "service", "other"].includes(
          item.kind as string,
        ) &&
        typeof item.description_quote === "string" &&
        item.description_quote.trim().length > 0 &&
        (item.stance === null ||
          ["positive", "negative", "mixed", "neutral"].includes(
            item.stance as string,
          )) &&
        Array.isArray(item.citation_urls) &&
        item.citation_urls.every((url) => typeof url === "string")
      );
    })
  )
    return null;
  return {
    coverage: result.coverage as VerifiedMentions["coverage"],
    items: result.items as MentionItem[],
  };
}
