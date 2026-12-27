import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import i18n from "../i18n";
import { runExperiment } from "../lab/experiment";
import { scenario } from "../lab/simulate";
import { MeasurementImpact } from "./MeasurementImpact";
import { searchComparison } from "./searchComparison";

afterEach(async () => {
  cleanup();
  await i18n.changeLanguage("zh-CN");
});

const { suggested } = scenario("product", false);
const data = runExperiment({
  kind: "product",
  en: false,
  mode: "normal",
  draft: suggested,
});

it("compares organic position independently of answers citing the selected URL", () => {
  render(
    <MeasurementImpact
      target={data.target}
      samples={data.after!}
      baseline={data.before}
      organic={data.search}
      baselineOrganic={data.baselineSearch}
      simulation
    />,
  );
  const row = screen
    .getByText(/自然排名： 第 1 位 → 第 1 位/)
    .closest("article")!;
  expect(row).toHaveTextContent(data.questions[0]);
  expect(row).toHaveTextContent("电脑端");
  expect(row).toHaveTextContent("1/2 → 2/2");
  expect(row.querySelector("a")).toBeNull();
  expect(screen.getAllByText(/前 2 名未发现 → 第 1 位/)).toHaveLength(2);
});

it("keeps a newer missing search and excludes other locales and evaluation questions", () => {
  const [first] = data.search;
  const later = {
    cohort: {
      ...first.cohort,
      measurement_id: "later",
      scheduled_at: "2026-02-01T00:00:00Z",
    },
    evidence: null,
  };
  const rows = searchComparison(data.after!, data.target, [
    later,
    first,
    {
      ...first,
      cohort: {
        ...first.cohort,
        protocol: { ...first.cohort.protocol, country: "GB" },
      },
    },
    {
      ...first,
      cohort: {
        ...first.cohort,
        question_binding: { purpose: "frozen_evaluation" },
        query: data.questions[1],
      },
    },
  ]);
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({ sample: later, total: 2, cited: 2 });
});

it("matches sections of a page without mixing different query parameters", () => {
  const [sample] = data.search;
  const rows = searchComparison(
    data.before,
    data.target,
    ["#facts", "?edition=2"].map((suffix) => ({
      ...sample,
      cohort: {
        ...sample.cohort,
        target: {
          kind: "url",
          url: `https://owned.example.org/product${suffix}`,
        },
      },
    })),
  );
  expect(rows.map((row) => row.cited)).toEqual([1, 0]);
});

it("counts one search result separately from AI answers and compares like devices", async () => {
  await i18n.changeLanguage("en");
  const [first] = data.search;
  const mobile = {
    ...first,
    cohort: {
      ...first.cohort,
      protocol: { ...first.cohort.protocol, device: "mobile" },
    },
  };
  const [row] = searchComparison(
    [data.before[1]],
    data.target,
    [first],
    [mobile],
  );
  expect(row.previous).toBeUndefined();
  expect(row.total).toBe(1);
  expect(row.cited).toBe(0);
  render(
    <MeasurementImpact
      samples={[data.before[1]]}
      target={data.target}
      organic={[first]}
    />,
  );
  expect(screen.getByText(/organic rank: #1/)).toBeVisible();
  expect(screen.getByText(/citing this page: 0\/1/)).toBeVisible();
});

it("shows independent search when neither period has a matched AI answer", () => {
  render(
    <MeasurementImpact
      target={data.target}
      samples={[{ ...data.before[0], observation: null }]}
      baseline={data.before}
      organic={data.search}
      baselineOrganic={data.baselineSearch}
    />,
  );
  expect(screen.getByText(/自然排名： 第 1 位 → 第 1 位/)).toBeVisible();
  expect(screen.getByText(/缺少可比回答/)).toBeVisible();
  expect(screen.getByText(/实际搜索条件记录不全/)).toBeVisible();
});

it("separates connector versions, location codes and observed device conflicts", () => {
  const [sample] = data.search;
  for (const extra of [
    { connector_version: "other" },
    { source_location_code: "other" },
  ]) {
    const cohort = {
      ...sample.cohort,
      protocol: { ...sample.cohort.protocol, ...extra },
    };
    const [row] = searchComparison(
      data.before,
      data.target,
      [sample],
      [{ ...sample, cohort }],
    );
    expect(row.previous).toBeUndefined();
  }
  const device = (value: string) => ({
    ...sample,
    evidence: {
      ...sample.evidence!,
      observation: {
        ...sample.evidence!.observation,
        actual_conditions: { device: { value, evidence_locator: "/device" } },
      },
    },
  });
  render(
    <MeasurementImpact
      target={data.target}
      samples={data.after!}
      baseline={data.before}
      organic={[device("mobile")]}
      baselineOrganic={[device("desktop")]}
    />,
  );
  expect(screen.getByText(/实际条件不同/)).toBeVisible();
  expect(screen.queryByText(/第 1 位 → 第 1 位/)).toBeNull();
});
