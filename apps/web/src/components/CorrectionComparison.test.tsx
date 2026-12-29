import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import i18n from "../i18n";
import { scenario, simulate } from "../lab/simulate";
import { decodeVerifiedMentions } from "../api/mentions";
import { compareMeasurements } from "./impactMetrics";
import { CorrectionComparison } from "./CorrectionComparison";
import "../i18n/reportCorrection";

const { target: product, baseline, suggested } = scenario("product", false);
const target = { ...product, aliases: ["Sample Mini"] };
const slot = (data: typeof baseline) => {
  const sample = simulate("product", false, data, "normal")[3];
  return {
    ...sample,
    question_binding: null,
    conditions: { ...sample.conditions, question_set_version: "ad_hoc.v1" },
  };
};
const previous = slot(baseline);
const current = slot(suggested);
const mention = (sample: typeof current) =>
  decodeVerifiedMentions(sample.mentions)!.items.find(
    (item) => item.name === target.name,
  )!;
const task = {
  ...mention(previous),
  id: "task",
  created_at: "2026-01-01T00:00:00Z",
  target_id: previous.target_id,
  source_name: "Catalog",
  source_quote: "Original fact",
  suggestion: "Corrected listing",
};
vi.mock("./ReportCorrection", () => ({
  useReportCorrections: () => ({
    tasks: {
      data: [
        task,
        { ...task, id: "brand", kind: "brand", source_quote: "Wrong kind" },
        {
          ...task,
          id: "other",
          target_id: "other",
          source_quote: "Wrong question",
        },
      ],
    },
  }),
}));
afterEach(cleanup);

function show(sample: typeof current) {
  const { matched } = compareMeasurements([previous], [sample], target);
  render(
    <CorrectionComparison
      tenantId="tenant"
      projectId="project"
      reportId="baseline"
      target={target}
      original={[previous]}
      pairs={matched}
    />,
  );
  fireEvent.click(screen.getByText("核对 1 条纠错建议与同题回答"));
}

it.each([
  ["2025-12-31T23:00:00Z", "记录建议时已有的回答"],
  ["2026-01-01T01:00:00Z", "记录建议后的回答"],
])("distinguishes observation timing at %s", (observed_at, label) => {
  show({ ...current, observation: { ...current.observation!, observed_at } });
  expect(screen.getByText(label)).toBeVisible();
});

it("matches only the selected subject and slot, including aliases", async () => {
  await i18n.changeLanguage("zh-CN");
  const quote = "Sample Mini has a new warranty.";
  const alias = {
    ...mention(current),
    name: target.aliases[0],
    description_quote: quote,
  };
  show({
    ...current,
    observation: { ...current.observation!, raw_answer: quote },
    mentions: {
      version: "geo.mentions.v1",
      status: "verified",
      coverage: "complete",
      items: [alias],
    },
  });
  expect(screen.getByText(task.description_quote)).toBeVisible();
  expect(screen.getByText("Original fact")).toBeVisible();
  expect(screen.getByText(/Corrected listing/)).toBeVisible();
  expect(screen.getByText(quote)).toBeVisible();
  expect(screen.queryByText(/^Wrong /)).toBeNull();
});
it("keeps a different model outside the matching evidence", () => {
  show({
    ...current,
    conditions: { ...current.conditions, model: "other model" },
  });
  expect(screen.getByText(/待补充同条件/)).toBeVisible();
});
it("keeps the original quote visible for identical descriptions", () => {
  show(previous);
  expect(screen.getAllByText(task.description_quote)).toHaveLength(2);
});
it("separates missing observations from verified zero mentions", () => {
  show({ ...current, observation: null });
  expect(screen.getByText(/待补充同条件/)).toBeVisible();
  cleanup();
  show({
    ...current,
    mentions: {
      version: "geo.mentions.v1",
      status: "verified",
      coverage: "complete",
      items: [],
    },
  });
  expect(screen.getByText(/提及次数为 0/)).toBeVisible();
});
