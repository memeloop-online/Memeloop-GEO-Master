import {
  scenario,
  simulate,
  type LabCase,
  type LabMode,
  type Draft,
} from "./simulate";
import { simulateSearch } from "./search";

export interface RunRequest {
  kind: LabCase;
  en: boolean;
  mode: LabMode;
  draft?: Draft;
}

export function runExperiment({ kind, en, mode, draft }: RunRequest) {
  const data = scenario(kind, en);
  const bothEdited =
    draft &&
    draft.owned !== data.baseline.owned &&
    draft.listing !== data.baseline.listing;
  return {
    simulation: true,
    ...data,
    before: simulate(kind, en, data.baseline, "normal"),
    after: draft ? simulate(kind, en, draft, mode) : undefined,
    controls: bothEdited
      ? {
          owned: simulate(
            kind,
            en,
            { ...data.baseline, owned: draft.owned },
            mode,
          ),
          listing: simulate(
            kind,
            en,
            { ...data.baseline, listing: draft.listing },
            mode,
          ),
        }
      : undefined,
    search: simulateSearch(
      kind,
      en,
      draft ?? data.baseline,
      draft ? mode : "normal",
    ),
    baselineSearch: draft
      ? simulateSearch(kind, en, data.baseline, "normal")
      : undefined,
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

export function correctListing(
  text: string,
  reference: ReturnType<typeof scenario>["reference"],
) {
  const lines = text.split("\n");
  let present = lines.some((line) => line.trim() === reference.current);
  return lines
    .flatMap((line) => {
      if (line.trim() !== reference.previous) return [line];
      if (present) return [];
      present = true;
      return [reference.current];
    })
    .join("\n");
}
