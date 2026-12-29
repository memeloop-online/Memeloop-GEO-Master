import type { MeasurementPeriodSample as Sample } from "../api/measurementReports";
import type { MeasurementTarget } from "../api/projects";
import { isMeasurementFocus } from "../api/measurementFocus";
import { decodeVerifiedMentions, type MentionItem } from "../api/mentions";
import { decodeVerifiedRecommendations } from "../api/recommendations";
import { questionIntent } from "./questionIntent";

export interface AnswerExcerpt {
  sample: Sample;
  covered: boolean;
  items: MentionItem[];
  earlier?: MentionItem[];
  tone: ReturnType<typeof answerTone>;
}

export function recurringFeedback(
  examples: AnswerExcerpt[],
  intentOf?: (sample: Sample) => string | undefined,
) {
  const groups = new Map<
    string,
    {
      kind: "concerns" | "strengths";
      intent: string;
      questions: Set<string>;
      providers: Set<string>;
      answers: AnswerExcerpt[];
    }
  >();
  for (const answer of examples) {
    const { sample, tone, covered } = answer;
    if (!covered || sample.question_binding?.purpose === "frozen_evaluation")
      continue;
    if (tone === "neutral" || tone === "unknown") continue;
    const kind = tone === "positive" ? "strengths" : "concerns";
    const intent = questionIntent(intentOf?.(sample)?.trim() ?? "");
    const { question, provider } = sample.conditions;
    const key = JSON.stringify([kind, intent, intent ? "" : question]);
    let group = groups.get(key);
    if (!group) {
      group = {
        kind,
        intent,
        questions: new Set(),
        providers: new Set(),
        answers: [],
      };
      groups.set(key, group);
    }
    group.questions.add(question);
    group.providers.add(provider);
    group.answers.push(answer);
  }
  const repeated = [...groups.values()]
    .filter((g) => g.questions.size > 1 || g.providers.size > 1)
    .sort(
      (a, b) =>
        b.questions.size - a.questions.size ||
        b.providers.size - a.providers.size ||
        b.answers.length - a.answers.length,
    );
  return ["concerns", "strengths"].flatMap((kind) =>
    repeated.filter((g) => g.kind === kind).slice(0, 1),
  );
}

function read(sample: Sample) {
  if (!sample.observation?.raw_answer.trim()) return null;
  return {
    picks: decodeVerifiedRecommendations(sample.recommendations),
    mentions: decodeVerifiedMentions(sample.mentions),
  };
}

function answerTone(items: MentionItem[]) {
  const tones = new Set(items.map((item) => item.stance));
  if (tones.has("mixed") || (tones.has("positive") && tones.has("negative")))
    return "mixed";
  if (tones.has("negative")) return "negative";
  if (tones.has("positive")) return "positive";
  return tones.has("neutral") ? "neutral" : "unknown";
}

function wording(items: MentionItem[]) {
  return JSON.stringify(
    [...new Set(items.map((item) => item.description_quote))].sort(),
  );
}

export function trackedShare(
  targets: readonly MeasurementTarget[],
  samples: Sample[],
  baseline?: Sample[],
) {
  const rows = targets.map((target) => ({
    target,
    picks: 0,
    mentions: 0,
    tones: { positive: 0, negative: 0, mixed: 0, neutral: 0, unknown: 0 },
    examples: [] as AnswerExcerpt[],
  }));
  let answers = 0,
    total = 0,
    complete = 0;
  for (const [i, sample] of samples.entries()) {
    const result = read(sample);
    if (!result) continue;
    const { mentions } = result;
    const other = baseline && read(baseline[i]);
    const picks = baseline && !other?.picks ? null : result.picks;
    const covered =
      mentions?.coverage === "complete" &&
      (!baseline || other?.mentions?.coverage === "complete");
    if (picks) answers++;
    if (covered) complete++;
    for (const row of rows) {
      const matches = (item: Pick<MeasurementTarget, "name" | "kind">) =>
        isMeasurementFocus(item, [row.target]);
      if (picks?.some(matches)) {
        row.picks++;
        total++;
      }
      const found = mentions?.items.filter(matches);
      if (!found?.length) continue;
      const tone = answerTone(found);
      if (covered) {
        row.mentions++;
        row.tones[tone]++;
      }
      const example: AnswerExcerpt = { items: found, sample, covered, tone };
      if (
        covered &&
        other?.mentions &&
        sample.question_binding?.purpose !== "frozen_evaluation"
      ) {
        const earlier = other.mentions.items.filter(matches);
        if (earlier.length && wording(earlier) !== wording(found))
          example.earlier = earlier;
      }
      row.examples.push(example);
    }
  }
  return { rows, answers, total, complete };
}
