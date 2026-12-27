import { fireEvent, render, screen, within } from "@testing-library/react";
import { expect, it } from "vitest";
import { scenario, simulate } from "../lab/simulate";
import i18n from "../i18n";
import { citationCoverage } from "./citationCoverage";
import { compareMeasurements } from "./impactMetrics";
import { MeasurementImpact } from "./MeasurementImpact";

const { target, baseline, suggested } = scenario("restaurant", false);
const original = simulate("restaurant", false, baseline, "normal");
const revised = simulate("restaurant", false, suggested, "normal");
const empty = simulate(
  "restaurant",
  false,
  { owned: "", listing: "" },
  "normal",
);
function changes(before = original, after = revised) {
  return citationCoverage(
    compareMeasurements(before, after, target).pairs,
    target,
  );
}

it("counts matched answer slots separately from unique questions", () => {
  const pages = changes();
  expect(pages).toHaveLength(2);
  for (const page of pages) {
    expect(page.previous.size).toBe(1);
    expect(page.current.size).toBe(3);
    expect(page.gained).toHaveLength(5);
    expect(page.retained).toHaveLength(1);
    expect(page.lost).toHaveLength(0);
    expect(page.url).not.toContain("alternative");
  }
  const removed = changes(original, empty);
  expect(removed.map((p) => p.lost.length)).toEqual([1, 1]);
  const stale = changes(
    original,
    simulate("restaurant", false, suggested, "stale"),
  );
  expect(stale.map((p) => [p.gained.length, p.lost.length])).toEqual([
    [0, 0],
    [0, 0],
  ]);
});

it("shows churn when the same page moves between questions with equal counts", () => {
  const [a, b] = changes([revised[0], empty[2]], [empty[0], revised[2]]);
  for (const page of [a, b]) {
    expect(page.lost[0].sample).toBe(revised[0]);
    expect(page.gained[0].sample).toBe(revised[2]);
    expect(page.previous.size).toBe(page.current.size);
  }
});

it("keeps missing and ambiguous slots out of losses", () => {
  const partial = simulate("restaurant", false, suggested, "partial");
  expect(changes(original, partial).every((p) => !p.lost.length)).toBe(true);
  expect(changes([original[0], original[0]], [empty[0]])).toEqual([]);
  expect(changes(original, [])).toEqual([]);
});

it("links the lost page to the baseline wording and keeps simulation offline", async () => {
  await i18n.changeLanguage("zh-CN");
  const view = render(
    <MeasurementImpact target={target} baseline={original} samples={empty} />,
  );
  const panel = screen.getByText("哪些页面的引用变了？").parentElement!;
  const link = within(panel).getByRole("link", {
    name: "owned.example.org/restaurant",
  });
  expect(link).toHaveAttribute("href", "https://owned.example.org/restaurant");
  const card = within(link.closest("article")!);
  fireEvent.click(card.getByText("流失 1 次 · 查看基线原文"));
  expect(await card.findByText(original[0].conditions.question)).toBeVisible();
  expect(
    card.getByText(original[0].observation!.raw_answer.split("\n")[1]),
  ).toBeVisible();
  view.rerender(
    <MeasurementImpact
      target={target}
      baseline={original}
      samples={revised}
      simulation
    />,
  );
  expect(within(panel).queryByRole("link")).toBeNull();
  expect(within(panel).getAllByText("新增 5 次 · 查看本次原文")).toHaveLength(
    2,
  );
});
