import {
  classifyBrandRecommendation,
  isMeasurementFocus,
} from "../api/measurementFocus";
import type { MentionItem, VerifiedMentions } from "../api/mentions";
import type { MeasurementTarget } from "../api/projects";
import type { RecommendationItem } from "../api/recommendations";
import { safeOriginalPublicUrl } from "../pages/PublicationLookupPanel";

export interface SourcePage {
  url: string;
  citationIndex: number;
  recommendations: RecommendationItem[];
  mentions: MentionItem[];
  focus: Set<string>;
  objects: Set<string>;
}

export function recommendationFocus(
  item: RecommendationItem,
  targets: readonly MeasurementTarget[],
) {
  return (
    targets.find((target) => isMeasurementFocus(item, [target])) ??
    targets.find(
      (target) => classifyBrandRecommendation([item], target) === "positive",
    )
  );
}

/** The ordered evidence list and the shortlist share the same answer and exact URLs. */
export function answerSources(
  citations: string[],
  recommendations: RecommendationItem[] | null,
  mentions: VerifiedMentions | null,
  targets: readonly MeasurementTarget[],
) {
  const pages = new Map<string, SourcePage>();
  const sites = new Map<string, SourcePage[]>();
  for (const [citationIndex, citation] of citations.entries()) {
    const url = safeOriginalPublicUrl(citation);
    if (!url || pages.has(url)) continue;
    const page: SourcePage = {
      url,
      citationIndex,
      recommendations: [],
      mentions: [],
      focus: new Set(),
      objects: new Set(),
    };
    pages.set(url, page);
    const host = new URL(url).hostname;
    if (!sites.has(host)) sites.set(host, []);
    sites.get(host)!.push(page);
  }
  function* sources(urls: string[]) {
    for (const url of new Set(urls.map(safeOriginalPublicUrl))) {
      const page = url && pages.get(url);
      if (page) yield page;
    }
  }
  for (const item of recommendations ?? []) {
    const focus = recommendationFocus(item, targets);
    for (const page of sources(item.citation_urls)) {
      if (focus) page.focus.add(focus.name);
      const entity = focus?.kind === item.kind ? focus : item;
      page.objects.add(`${entity.kind}:${entity.name.trim()}`);
      page.recommendations.push(item);
    }
  }
  for (const item of mentions?.items ?? []) {
    const focus = targets.find((target) => isMeasurementFocus(item, [target]));
    if (!focus) continue;
    for (const page of sources(item.citation_urls)) {
      page.focus.add(focus.name);
      page.mentions.push(item);
    }
  }
  const priorities = [...sites].flatMap(([host, entries]) => {
    const linked = entries.filter(
      (page) => page.focus.size || page.recommendations.length,
    );
    if (!linked.length) return [];
    const focused = linked.filter((page) => page.focus.size);
    const names = new Set(linked.flatMap((page) => [...page.objects]));
    const example = focused[0] ?? linked[0];
    return [
      { host, example, names, focused: focused.length, linked: linked.length },
    ];
  });
  priorities.sort(
    (a, b) =>
      b.focused - a.focused ||
      b.names.size - a.names.size ||
      b.linked - a.linked,
  );
  return { pages, sites, priorities: priorities.slice(0, 2) };
}
