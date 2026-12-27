import type { MeasurementPeriodSample as Sample } from "../api/measurementReports";
import type { MeasurementTarget } from "../api/projects";
import { isMeasurementFocus } from "../api/measurementFocus";
import { decodeVerifiedMentions, type MentionItem } from "../api/mentions";
import { decodeVerifiedRecommendations } from "../api/recommendations";

export interface AnswerExcerpt {
  sample: Sample;
  covered: boolean;
  items: MentionItem[];
  tone: ReturnType<typeof answerTone>;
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
      row.examples.push({ items: found, sample, covered, tone });
    }
  }
  return { rows, answers, total, complete };
}
