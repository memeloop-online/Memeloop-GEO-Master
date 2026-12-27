import {
  scenario,
  simulate,
  type LabCase,
  type LabMode,
  type Draft,
} from "./simulate";

export interface RunRequest {
  kind: LabCase;
  en: boolean;
  mode: LabMode;
  draft?: Draft;
}

export function runExperiment({ kind, en, mode, draft }: RunRequest) {
  const data = scenario(kind, en);
  return {
    simulation: true,
    ...data,
    before: simulate(kind, en, data.baseline, "normal"),
    after: draft ? simulate(kind, en, draft, mode) : undefined,
  };
}

export function addFacts(current: string, suggested: string) {
  const present = new Set(current.split("\n").map((line) => line.trim()));
  return [
    current,
    ...suggested.split("\n").filter((line) => !present.has(line)),
  ]
    .filter(Boolean)
    .join("\n");
}
