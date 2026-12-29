import type { Opportunity, PageEvidence } from "./impactMetrics";

export interface OpportunitySite {
  host: string;
  pages: Opportunity[];
  questions: Set<string>;
  providers: Set<string>;
  answers: Set<PageEvidence["sample"]>;
}

/** Pages arrive in priority order. Each answer can cite several pages on one site. */
export function opportunitySites(pages: Opportunity[]) {
  const sites = new Map<string, OpportunitySite>();
  for (const page of pages) {
    const host = new URL(page.url).hostname;
    const site: OpportunitySite = sites.get(host) ?? {
      host,
      pages: [],
      questions: new Set(),
      providers: new Set(),
      answers: new Set(),
    };
    site.pages.push(page);
    for (const { sample } of page.evidence) {
      site.answers.add(sample);
      site.questions.add(sample.conditions.question);
      site.providers.add(sample.conditions.provider);
    }
    sites.set(host, site);
  }
  return [...sites.values()].sort(
    (a, b) =>
      b.questions.size - a.questions.size ||
      b.providers.size - a.providers.size ||
      b.answers.size - a.answers.size ||
      a.host.localeCompare(b.host),
  );
}
