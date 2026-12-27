import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { expect, it } from "vitest";
import { scenario, simulate } from "../lab/simulate";
import i18n from "../i18n";
import { citationCoverage, citationSites } from "./citationCoverage";
import { CitationChanges } from "./CitationChanges";
import { compareMeasurements, recommendationEvidence } from "./impactMetrics";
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

function citing(index: number, ...paths: string[]) {
  const sample = revised[index];
  const urls = paths.map((path) => `https://${path}`);
  const item = recommendationEvidence(sample)![0];
  return {
    ...sample,
    observation: { ...sample.observation!, citations: urls },
    recommendations: {
      version: "geo.recommendations.v2",
      status: "verified",
      items: [{ ...item, citation_urls: urls }],
    },
  };
}

it("counts a changed article as a retained site and deduplicates pages within a slot", () => {
  const a = "guide.example.org/a",
    b = "guide.example.org/b",
    c = "guide.example.org/c";
  const pages = changes(
    [citing(0, a, b), citing(1, a), citing(2, a), empty[3]],
    [
      citing(0, c),
      citing(1, b, c),
      empty[2],
      citing(3, b, "local.guide.example.org/b"),
    ],
  );
  expect(citationSites(pages)).toMatchObject([
    {
      host: "guide.example.org",
      previous: 2,
      current: 2,
      gained: 1,
      retained: 2,
      lost: 1,
    },
    {
      host: "local.guide.example.org",
      previous: 0,
      current: 1,
      gained: 1,
      retained: 0,
      lost: 0,
    },
  ]);
});

it("opens individual source pages and both sides of a site link change", async () => {
  await i18n.changeLanguage("zh-CN");
  const pages = changes(
    [citing(0, "guide.example.org/first")],
    [citing(0, "guide.example.org/next")],
  );
  const view = render(<CitationChanges pages={pages} simulation={false} />);
  expect(
    screen.getByText("引用本站的回答：新增 0 · 持续 1 · 流失 0"),
  ).toBeVisible();
  fireEvent.click(screen.getByText("查看本站 2 个页面的引用变化"));
  for (const key of ["first", "next"]) {
    const name = `guide.example.org/${key}`;
    expect(screen.getByRole("link", { name })).toHaveAttribute(
      "href",
      `https://${name}`,
    );
  }
  fireEvent.click(screen.getByText("流失 1 次 · 查看基线原文"));
  expect(await screen.findByText(revised[0].conditions.question)).toBeVisible();
  await act(async () => {
    await i18n.changeLanguage("en");
  });
  view.rerender(<CitationChanges pages={pages} simulation />);
  expect(
    screen.getByText(
      "Answers citing this site: 0 gained · 1 retained · 0 lost",
    ),
  ).toBeVisible();
  expect(screen.queryByRole("link")).toBeNull();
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
