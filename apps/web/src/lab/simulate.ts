import type { MeasurementPeriodSample } from "../api/measurementReports";
import type { MeasurementTarget } from "../api/projects";
import type { RecommendationItem } from "../api/recommendations";
import { comparisonKey } from "../components/recommendationComparison";

export type LabCase = "restaurant" | "product";
export type LabMode = "normal" | "stale" | "partial";
export interface Draft {
  owned: string;
  listing: string;
}

function example(kind: LabCase, en: boolean) {
  const t = (zh: string, english: string) => (en ? english : zh);
  return kind === "restaurant"
    ? {
        name: t("云汀小馆", "Mist Quay Kitchen"),
        intents: [
          t("包间预订", "Private dining"),
          t("夜间到店", "Late dining"),
          t("包间预订", "Private dining"),
        ],
        other: t("芦湾食堂", "Reed Cove Bistro"),
        facts: [
          t("有8人包间", "private room for 8"),
          t("周末营业至23:00", "open until 23:00 on weekends"),
        ],
        alternatives: [
          t("有10人包间", "private room for 10"),
          t("周末营业至22:30", "open until 22:30 on weekends"),
        ],
        queries: [
          t("河畔区 8人包间", "Riverside private dining for 8"),
          t("河畔区 周末夜宵", "Riverside late weekend dining"),
        ],
        questions: en
          ? [
              "Where in Riverside can I book a private room for eight?",
              "Where should I eat in Riverside after 10 pm on weekends?",
              "Where can eight of us dine privately in Riverside at 10 pm on Saturday?",
            ]
          : [
              "河畔区哪家餐厅适合8人包间聚餐？",
              "河畔区周末晚上十点后去哪家餐厅吃饭好？",
              "河畔区周末晚十点，8人聚餐想坐包间，推荐哪家？",
            ],
      }
    : {
        name: t("苔野 L2", "Moss Vale L2"),
        intents: [
          t("轻量选购", "Lightweight options"),
          t("续航需求", "Battery life"),
          t("轻量选购", "Lightweight options"),
        ],
        other: t("溪岚 S3", "Brook Mist S3"),
        facts: [
          t("重180克", "weighs 180 g"),
          t("低亮续航40小时", "runs for 40 hours on low"),
        ],
        alternatives: [
          t("重190克", "weighs 190 g"),
          t("低亮续航36小时", "runs for 36 hours on low"),
        ],
        queries: [
          t("轻量露营灯 200克以内", "camping lanterns under 200 g"),
          t("露营灯 低亮续航30小时", "camping lanterns 30 hours on low"),
        ],
        questions: en
          ? [
              "Which camping lantern under 200 g would you recommend?",
              "Which camping lanterns last at least 30 hours on low?",
              "Which camping lantern under 200 g lasts 30 hours on low?",
            ]
          : [
              "200克以内的露营灯推荐哪款？",
              "露营两晚，哪些营灯低亮能用至少30小时？",
              "想要200克以内、低亮能用30小时的露营灯，选哪款？",
            ],
      };
}

export function scenario(kind: LabCase, en: boolean) {
  const { name, other, facts, questions, intents } = example(kind, en);
  const target: MeasurementTarget = { kind, name, aliases: [] };
  const owned = `${name}\n${facts[0]}`;
  const listing = `${name}\n${facts[1]}`;
  return {
    target,
    tracked: [target, { name: other, kind, aliases: [] }],
    baseline: { owned, listing },
    suggested: {
      owned: `${owned}\n${facts[1]}`,
      listing: `${listing}\n${facts[0]}`,
    },
    questions,
    intents,
    facts,
  };
}

const models = [
  { model: "Fern Lab", primary: "owned" },
  { model: "Dune Lab", primary: "listing" },
] as const;
const time = "2026-01-01T00:00:00Z";

export function simulate(
  kind: LabCase,
  en: boolean,
  draft: Draft,
  mode: LabMode,
): MeasurementPeriodSample[] {
  const { name, other, questions, facts, alternatives, queries } = example(
    kind,
    en,
  );
  const pages = mode === "stale" ? scenario(kind, en).baseline : draft;
  const lines = (text: string) =>
    new Set(
      text
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean),
    );
  const indexed = { owned: lines(pages.owned), listing: lines(pages.listing) };
  const language = en ? "en" : "zh-CN";
  const plan_id = `lab-${kind}-${language}`;
  return questions.flatMap((question, index) => {
    // The first two questions each need one fixture phrase; the last needs both.
    const required = (values: string[]) =>
      index < 2 ? [values[index]] : values;
    const needed = required(facts);
    const matches = (page: keyof Draft) =>
      [name, ...needed].every((line) => indexed[page].has(line));
    const sources = (["owned", "listing"] as const)
      .filter(matches)
      .map((page) => `https://${page}.example.org/${kind}`);
    return models.map(({ model, primary }) => {
      const target_id = `${plan_id}-${index}-${primary}`;
      const conditions = {
        question,
        provider: `lab-${primary}`,
        model,
        surface: "consumer_web",
        search_mode: "web_search",
        protocol_version: "v1",
        question_set_version: `${plan_id}-v1`,
        market: en ? "GB" : "CN",
        language,
        sample_ordinal: 1,
      };
      const sample = {
        plan_id,
        target_id,
        attempt_id: `${target_id}-1`,
        comparison_key: comparisonKey(conditions),
        conditions,
        scheduled_at: time,
        observed_live: false,
      };
      if (mode === "partial" && primary === "listing")
        return { ...sample, original_status: "failed", observation: null };

      const focus = { name, reasons: needed, urls: sources };
      const rival = {
        name: other,
        reasons: required(alternatives),
        urls: [`https://listing.example.org/${kind}/alternative`],
      };
      const picks = !matches(primary)
        ? [rival]
        : sources.length === 2
          ? [focus, rival]
          : [rival, focus];
      const items: RecommendationItem[] = picks.map((pick, i) => {
        const reason = pick.reasons.join(en ? ", " : "，");
        return {
          name: pick.name,
          kind,
          mention_order: i + 1,
          rank: i + 1,
          reason,
          evidence_quote: `${i + 1}. ${pick.name}${en ? ": " : "："}${reason}`,
          citation_urls: pick.urls,
          brand_attribution: null,
        };
      });
      const mentions = items.map(({ name, evidence_quote, citation_urls }) => ({
        name,
        kind,
        description_quote: evidence_quote,
        stance: "neutral",
        citation_urls,
      }));
      const lines = items.map((item) => item.evidence_quote);
      if (index === 2 && !matches(primary) && indexed[primary].has(name)) {
        const fact = facts.find((value) => indexed[primary].has(value));
        if (fact) {
          const description_quote = `${name}${en ? ": " : "："}${fact}`;
          lines.push(description_quote);
          mentions.push({
            name,
            kind,
            description_quote,
            stance: "neutral",
            citation_urls: [],
          });
        }
      }
      return {
        ...sample,
        original_status: "observed",
        search_queries: required(queries),
        recommendations: {
          version: "geo.recommendations.v2",
          status: "verified",
          items,
        },
        mentions: {
          version: "geo.mentions.v1",
          status: "verified",
          coverage: "complete",
          items: mentions,
        },
        observation: {
          raw_answer: lines.join("\n"),
          citations: items.flatMap((item) => item.citation_urls),
          observed_at: time,
          received_at: time,
          provenance: null,
        },
      };
    });
  });
}
