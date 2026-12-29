import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { expect, it } from "vitest";
import { decodeVerifiedRecommendations } from "../api/recommendations";
import i18n from "../i18n";
import { scenario, simulate } from "../lab/simulate";
import { simulateSearch } from "../lab/search";
import { MeasurementImpact } from "./MeasurementImpact";

it("separates missing evidence from answers recommending other options", async () => {
  await i18n.changeLanguage("zh-CN");
  const { target, baseline } = scenario("product", false);
  const [hit, miss] = simulate("product", false, baseline, "normal");
  render(
    <MeasurementImpact
      target={target}
      samples={[hit, miss, { ...miss, recommendations: null }]}
      intentOf={(sample) => (sample === hit ? "purchase" : undefined)}
    />,
  );
  const unknown = screen.getByText(/意图未知 · 0%/);
  expect(unknown).toHaveTextContent("0% (0/1)");
  fireEvent.click(unknown);
  const evidence = within(unknown.closest("details")!);
  expect(await evidence.findByText(/本次推荐了其他对象/)).toBeVisible();
  expect(evidence.getByText(/推荐结果待确认/)).toBeVisible();
});

it.each([false, true])(
  "shows missing answers in the correct window (baseline: %s)",
  async (before) => {
    await i18n.changeLanguage("zh-CN");
    const { target, baseline } = scenario("product", false);
    const partial = simulate("product", false, baseline, "partial");
    render(
      <MeasurementImpact
        target={target}
        simulation
        baseline={before ? partial : undefined}
        samples={
          before ? simulate("product", false, baseline, "normal") : partial
        }
      />,
    );
    const platform = within(
      screen.getByRole("region", { name: "按平台看推荐率" }),
    );
    const row = platform.getByText(/Dune Lab ·/);
    expect(row).toHaveTextContent(before ? "基线缺测 3 次" : "本次缺测 3 次");
    expect(row).not.toHaveTextContent(/待确认|%/);
    fireEvent.click(row);
    expect(
      (
        await platform.findAllByText(before ? /CN · 基线缺测/ : /CN · 本次缺测/)
      )[0],
    ).toBeVisible();
  },
);

it("puts a lost market first when the overall change is zero", async () => {
  await i18n.changeLanguage("en");
  const { target, baseline } = scenario("restaurant", true);
  const [hit, miss] = simulate("restaurant", true, baseline, "normal");
  const other = { ...miss, conditions: { ...miss.conditions, market: "US" } };
  const samples = [
    { ...other, recommendations: hit.recommendations },
    { ...hit, recommendations: miss.recommendations },
  ];
  render(
    <MeasurementImpact
      samples={samples}
      baseline={[hit, other]}
      target={target}
      intentOf={(sample) =>
        sample.conditions.market === "US" ? "purchase" : "comparison"
      }
    />,
  );
  const market = screen.getByRole("region", {
    name: "Recommendation rate by market",
  });
  const [loss, gain] = market.querySelectorAll("summary");
  expect(loss).toHaveTextContent("GB · 100% (1/1) → 0% (0/1) · -100 pp");
  expect(gain).toHaveTextContent("US · 0% (0/1) → 100% (1/1) · +100 pp");
  const platforms = screen.getByRole("region", {
    name: "Recommendation rate by platform",
  });
  const [decline, improvement] = platforms.querySelectorAll("summary");
  expect(decline).toHaveTextContent(
    "lab-owned · Web · 100% (1/1) → 0% (0/1) · -100 pp",
  );
  expect(improvement).toHaveTextContent(
    "lab-listing · Web · 0% (0/1) → 100% (1/1) · +100 pp",
  );
  fireEvent.click(loss);
  expect(
    await within(market).findByText(hit.conditions.question),
  ).toBeVisible();
  expect(market.querySelector("blockquote")).toBeVisible();
  const intent = screen.getByRole("region", {
    name: "Recommendation rate by intent",
  });
  expect(intent.querySelector("summary")).toHaveTextContent(
    "Comparison · 100% (1/1)",
  );
});

it("keeps missing platforms visible with their questions outside the paired rates", async () => {
  await i18n.changeLanguage("zh-CN");
  const { target, baseline, suggested, questions } = scenario(
    "restaurant",
    false,
  );
  render(
    <MeasurementImpact
      target={target}
      baseline={simulate("restaurant", false, baseline, "normal")}
      samples={simulate("restaurant", false, suggested, "partial")}
      simulation
    />,
  );
  const platform = within(
    screen.getByRole("region", { name: "按平台看推荐率" }),
  );
  expect(platform.getByText(/Fern Lab · 33.3%/)).toHaveTextContent(
    "33.3% (1/3) → 100% (3/3)",
  );
  const gap = platform.getByText(/Dune Lab · 暂无可比回答/);
  expect(gap).toHaveTextContent("本次缺测 3 次");
  expect(gap).not.toHaveTextContent("%");
  fireEvent.click(gap);
  expect(await platform.findAllByText(/Dune Lab · CN · 本次缺测/)).toHaveLength(
    3,
  );
  expect(platform.getAllByText(questions[0])[0]).toBeVisible();
});

it("keeps matched complete mentions when recommendation evidence is unavailable", async () => {
  await i18n.changeLanguage("zh-CN");
  const { target, tracked, baseline, suggested } = scenario("product", false);
  const before = simulate("product", false, baseline, "normal")[1];
  const current = simulate("product", false, suggested, "normal")[1];
  render(
    <MeasurementImpact
      target={target}
      tracked={tracked}
      baseline={[{ ...before, recommendations: null }]}
      samples={[current]}
    />,
  );
  const peers = screen
    .getByText("AI 如何描述你")
    .closest(".impact-priorities")!;
  expect(peers).toHaveTextContent("提及率 0% (0/1) → 100% (1/1)");
  expect(peers).toHaveTextContent("组内推荐份额 — → —");
  expect(screen.queryByText(/请选择含有相同问题/)).toBeNull();
});

it("shows the same peer set, matched rates and original wording for each peer", async () => {
  await i18n.changeLanguage("zh-CN");
  const { target, tracked, baseline, suggested } = scenario("product", false);
  const before = simulate("product", false, baseline, "normal");
  const after = simulate("product", false, suggested, "normal");
  render(
    <MeasurementImpact
      target={target}
      tracked={[...tracked, { ...target, name: "Unrelated", kind: "service" }]}
      samples={after}
      baseline={before}
    />,
  );
  const peers = screen
    .getByText("AI 如何描述你")
    .closest(".impact-priorities")!;
  expect(peers).toHaveTextContent("25% (2/8) → 50% (6/12)");
  expect(peers).toHaveTextContent("75% (6/8) → 50% (6/12)");
  expect(peers).toHaveTextContent("提及率 66.7% (4/6) → 100% (6/6)");
  expect(peers).not.toHaveTextContent("Unrelated");
  const excerpt = after[0].observation!.raw_answer.split("\n")[0];
  expect(peers).toHaveTextContent(excerpt);
  expect(peers.querySelectorAll("blockquote")).toHaveLength(1);
  expect(peers.querySelector(".tracked-tones")).toHaveTextContent("中性 4");
  expect(peers.querySelector(".tracked-tones")).toHaveTextContent("正面 2");
  fireEvent.click(screen.getByText(`${target.name} · 查看本次 6 份回答`));
  await waitFor(() =>
    expect(peers.querySelectorAll("blockquote")).toHaveLength(5),
  );
  expect(peers.querySelector(".tracked-preview")).toBeNull();
  expect(peers).toHaveTextContent(excerpt);
});

it("opens the repeated concern in place and clears it when the answers change", async () => {
  await i18n.changeLanguage("zh-CN");
  const { target, baseline, suggested, questions, intents } = scenario(
    "restaurant",
    false,
  );
  const before = simulate("restaurant", false, baseline, "normal");
  const view = (samples: typeof before) => (
    <MeasurementImpact
      target={target}
      samples={samples}
      intentOf={(sample) =>
        intents[questions.indexOf(sample.conditions.question)]
      }
    />
  );
  const { container, rerender } = render(view(before));
  const concerns = screen.getByText(/AI 有顾虑的提问 · 包间预订/);
  expect(concerns).toHaveTextContent("1 个问题 · 2 个平台 · 2 份回答");
  fireEvent.click(concerns);
  const evidence = within(concerns.closest("details")!);
  expect(await evidence.findByText(/还得确认营业时间/)).toBeVisible();
  expect(evidence.getByText(/八人包间还需提前确认/)).toBeVisible();
  expect(evidence.getAllByRole("article")).toHaveLength(2);
  fireEvent.click(screen.getByText(`${target.name} · 查看本次 4 份回答`));
  await waitFor(() =>
    expect(
      container.querySelectorAll(".tracked-comparison article"),
    ).toHaveLength(4),
  );
  expect(concerns.closest("details")).not.toHaveAttribute("open");
  fireEvent.click(concerns);
  await waitFor(() => expect(evidence.getAllByRole("article")).toHaveLength(2));
  rerender(view(simulate("restaurant", false, suggested, "normal")));
  expect(screen.queryByText(/AI 有顾虑的提问/)).toBeNull();
  expect(screen.getByText(/AI 给出好评的提问 · 包间预订/)).toBeVisible();
  expect(container.querySelector(".tracked-preview")).toBeVisible();
});

it("shows the active name's evidence and keeps supplementary quotes outside tone counts", async () => {
  await i18n.changeLanguage("en");
  const { target, tracked, suggested } = scenario("restaurant", true);
  const [first, second] = simulate("restaurant", true, suggested, "normal");
  const partial = {
    ...first,
    mentions: { ...(first.mentions as object), coverage: "partial" },
  };
  const view = render(
    <MeasurementImpact
      target={target}
      tracked={tracked}
      samples={[partial, second]}
    />,
  );
  const preview = () => view.container.querySelector(".tracked-preview")!;
  expect(preview()).toHaveTextContent(second.conditions.model);
  expect(preview()).toHaveTextContent(target.name);
  expect(screen.getAllByText("Neutral 1")).toHaveLength(2);
  view.rerender(
    <MeasurementImpact
      target={tracked[1]}
      tracked={tracked}
      samples={[partial]}
    />,
  );
  expect(preview()).toHaveTextContent(tracked[1].name);
  expect(preview()).toHaveTextContent("Additional excerpt");
  expect(view.container.querySelector(".tracked-tones")).toBeNull();
});

it("keeps both sides of a mixed answer together in the visible evidence", async () => {
  await i18n.changeLanguage("zh-CN");
  const { target, suggested } = scenario("product", false);
  const [first, second] = simulate("product", false, suggested, "normal");
  const items = [
    { stance: "positive", description_quote: "续航时间长。" },
    { stance: "positive", description_quote: "屏幕清晰。" },
    { stance: "negative", description_quote: "携带起来比较重。" },
  ].map((item) => ({
    ...item,
    name: target.name,
    kind: target.kind,
    citation_urls: [],
  }));
  const mixed = {
    ...second,
    observation: {
      ...second.observation!,
      raw_answer: `${target.name}：续航时间长。屏幕清晰。携带起来比较重。`,
    },
    recommendations: null,
    mentions: { ...(second.mentions as object), items },
  };
  const { container } = render(
    <MeasurementImpact target={target} samples={[first, mixed]} />,
  );
  const preview = container.querySelector(".tracked-preview")!;
  expect(preview).toHaveTextContent(second.conditions.model);
  expect(preview).toHaveTextContent("正面 · 续航时间长。");
  expect(preview).toHaveTextContent("负面 · 携带起来比较重。");
  expect(preview.querySelectorAll("blockquote")).toHaveLength(2);
  expect(container.querySelector(".tracked-tones")).toHaveTextContent(
    "正反兼有 1",
  );
  fireEvent.click(screen.getByText(`${target.name} · 查看本次 2 份回答`));
  await waitFor(() =>
    expect(container.querySelector("details article")).toHaveTextContent(
      "携带起来比较重。",
    ),
  );
  expect(container.querySelector("details article")).toHaveTextContent(
    "屏幕清晰。",
  );
});

it("prioritizes sites by distinct questions and keeps the evidence for each page", async () => {
  await i18n.changeLanguage("zh-CN");
  const { target, baseline } = scenario("product", false);
  const rows = simulate("product", false, baseline, "normal");
  const first = "https://guide.example.org/a";
  const second = "https://guide.example.org/b";
  const other = "https://shop.guide.example.org/a";
  const evidence = (index: number, urls: string[]) => {
    const row = rows[index];
    const pick = decodeVerifiedRecommendations(row.recommendations)![0];
    return {
      ...row,
      observation: { ...row.observation!, citations: urls },
      recommendations: {
        ...row.recommendations!,
        items: [{ ...pick, citation_urls: urls }],
      },
    };
  };
  render(
    <MeasurementImpact
      target={target}
      samples={[
        evidence(1, [first, second, other]),
        evidence(2, [first, other]),
        evidence(3, [other]),
        evidence(5, [second]),
      ]}
      followUp={({ url }) => <button>{url}</button>}
    />,
  );
  fireEvent.click(
    screen.getByRole("button", { name: /优先查看 guide.example.org/ }),
  );
  const site = within(screen.getByRole("region", { name: "优先跟进的页面" }));
  expect(
    site.getByText("本站 2 个页面 · 3 个问题 · 2 个平台 · 3 份回答"),
  ).toBeVisible();
  expect(site.getByRole("button", { name: first })).toBeVisible();
  fireEvent.click(site.getByText("查看本站另外 1 个页面"));
  expect(site.getByRole("button", { name: second })).toBeVisible();
  fireEvent.click(site.getByText(/shop\.guide\.example\.org · 本站 1 个页面/));
  expect(site.getByRole("button", { name: other })).toBeVisible();
});

it("puts the selected business and a cited page before peer details", async () => {
  await i18n.changeLanguage("zh-CN");
  const { target, tracked, baseline } = scenario("restaurant", false);
  const samples = simulate("restaurant", false, baseline, "normal");
  const followUp = ({ url }: { url: string }) => <button>{url}</button>;
  const view = render(
    <MeasurementImpact
      target={target}
      tracked={tracked}
      samples={samples}
      followUp={followUp}
    />,
  );
  const active = () => view.container.querySelector(".tracked-row")!;
  const peers = () => screen.getByText("同类对比").closest("details")!;
  expect(active()).toHaveTextContent("25% (2/8)");
  expect(peers().open).toBe(false);
  const action = "https://listing.example.org/restaurant/alternative";
  fireEvent.click(
    screen.getByRole("button", { name: /优先查看 listing.example.org/ }),
  );
  const page = screen.getByRole("region", { name: "优先跟进的页面" });
  expect(page).toHaveFocus();
  expect(screen.getByRole("button", { name: action })).toBeVisible();
  expect(page.compareDocumentPosition(peers())).toBe(
    Node.DOCUMENT_POSITION_FOLLOWING,
  );
  fireEvent.click(screen.getByText("同类对比"));
  expect(peers().open).toBe(true);
  view.rerender(
    <MeasurementImpact
      target={tracked[1]}
      tracked={tracked}
      samples={samples}
      followUp={followUp}
    />,
  );
  expect(active()).toHaveTextContent(tracked[1].name);
  expect(active()).toHaveTextContent("75% (6/8)");
  expect(screen.queryByRole("button", { name: action })).toBeNull();
  expect(peers().open).toBe(false);
});

it("keeps search rank, excerpts and the follow-up on the selected answer", async () => {
  await i18n.changeLanguage("zh-CN");
  const { target, baseline, questions } = scenario("product", false);
  const samples = simulate("product", false, baseline, "normal");
  samples[0].search_queries = ["便携营灯 重量对比"];
  const organic = simulateSearch("product", false, baseline, "normal");
  const show = (rows: typeof samples) => (
    <MeasurementImpact
      target={target}
      samples={rows}
      organic={organic}
      followUp={({ sample }) => <output>{sample.target_id}</output>}
    />
  );
  const view = render(show(samples));
  const picker = screen.getByText("切换推荐依据 · 1/6");
  const card = picker.closest("article")!;
  expect(card).toHaveTextContent("AI 实际检索词：便携营灯 重量对比");
  expect(card).toHaveTextContent(/该页自然排名：.*第 2 位/);
  expect(card).toHaveTextContent("电脑端");
  fireEvent.click(picker);
  const answers = within(
    await screen.findByRole("group", {
      name: "引用 listing.example.org 的推荐依据",
    }),
  ).getAllByRole("button");
  expect(answers).toHaveLength(6);
  fireEvent.click(answers[5]);
  expect(picker).toHaveFocus();
  expect(picker.parentElement).not.toHaveAttribute("open");
  expect(picker).toHaveTextContent("切换推荐依据 · 6/6");
  expect(card.querySelector("blockquote")).toHaveTextContent(
    samples[5].observation!.raw_answer.split("\n")[0],
  );
  expect(card).toHaveTextContent(questions[2]);
  expect(card).not.toHaveTextContent("便携营灯 重量对比");
  expect(card).toHaveTextContent(
    "AI 实际检索词：轻量露营灯 200克以内 · 露营灯 低亮续航30小时",
  );
  expect(card).toHaveTextContent(/该页自然排名：.*第 1 位/);
  expect(within(card).getByRole("status")).toHaveTextContent(
    samples[5].target_id,
  );
  view.rerender(show([...samples].reverse()));
  expect(card).toHaveTextContent("露营灯 低亮续航30小时");
  expect(within(card).getByRole("status")).toHaveTextContent(
    samples[5].target_id,
  );
  view.rerender(show(samples.slice(0, 1)));
  expect(picker).not.toBeInTheDocument();
  expect(within(card).getByRole("status")).toHaveTextContent(
    samples[0].target_id,
  );
});

it("labels simulated queries and omits the line without query evidence", async () => {
  await i18n.changeLanguage("en");
  const { target, baseline, questions } = scenario("restaurant", true);
  const [sample] = simulate("restaurant", true, baseline, "normal");
  const show = (row: typeof sample) => (
    <MeasurementImpact target={target} samples={[row]} simulation />
  );
  const view = render(show(sample));
  const page = screen.getByRole("region", { name: "Pages to prioritize" });
  expect(page).toHaveTextContent(questions[0]);
  expect(
    within(page).getByText(
      "Simulated AI search queries: Riverside private dining for 8",
    ),
  ).toBeVisible();
  view.rerender(show({ ...sample, search_queries: [] }));
  expect(screen.queryByText(/search queries/i)).toBeNull();
  delete sample.search_queries;
  view.rerender(show(sample));
  expect(screen.queryByText(/search queries/i)).toBeNull();
});

it("labels the available question groups and shows totals only for mixed answers", async () => {
  await i18n.changeLanguage("zh-CN");
  const { target, suggested } = scenario("restaurant", false);
  const [first, second] = simulate("restaurant", false, suggested, "normal");
  const named = {
    ...first,
    conditions: { ...first.conditions, question: `${target.name}怎么样？` },
  };
  const view = render(<MeasurementImpact target={target} samples={[first]} />);
  expect(screen.getByText("推荐率")).toBeInTheDocument();
  expect(screen.queryByText("主动推荐率")).toBeNull();

  const mixed = [named, second];
  const subjectsOf = (sample: typeof first) =>
    sample === named ? [target] : [];
  view.rerender(
    <MeasurementImpact
      target={target}
      samples={mixed}
      baseline={mixed}
      subjectsOf={subjectsOf}
    />,
  );
  expect(screen.getAllByRole("term")[0]).toHaveTextContent("主动推荐率");
  expect(screen.getByText("点名后的推荐率")).toBeInTheDocument();
  expect(screen.getByText("总推荐率 0 个百分点")).toBeInTheDocument();
  expect(screen.getByText("总推荐率").nextElementSibling).toHaveTextContent(
    "100% (2/2) → 100% (2/2)",
  );
  view.rerender(
    <MeasurementImpact
      target={target}
      samples={[named]}
      subjectsOf={subjectsOf}
    />,
  );
  expect(screen.queryByText("主动推荐率")).toBeNull();
  expect(screen.queryByText("总推荐率")).toBeNull();
  expect(
    screen.getByText("点名后的推荐率").nextElementSibling,
  ).toHaveTextContent("100% (1/1)");
  view.rerender(
    <MeasurementImpact
      target={target}
      samples={[second]}
      subjectsOf={subjectsOf}
    />,
  );
  expect(screen.queryByText("点名后的推荐率")).toBeNull();
  expect(screen.queryByText("总推荐率")).toBeNull();
  expect(screen.getByText("主动推荐率").nextElementSibling).toHaveTextContent(
    "100% (1/1)",
  );
  view.rerender(
    <MeasurementImpact
      target={target}
      samples={mixed}
      subjectsOf={(sample) => (sample === second ? [] : undefined)}
    />,
  );
  expect(screen.getByText(/1 份回答的提问对象待判断/)).toBeVisible();
  expect(screen.queryByText("点名后的推荐率")).toBeNull();
  expect(screen.getByText("主动推荐率").nextElementSibling).toHaveTextContent(
    "100% (1/1)",
  );
  expect(screen.getByText("总推荐率").nextElementSibling).toHaveTextContent(
    "100% (2/2)",
  );
});

it("replaces the changed answers when retesting a subset or the original pages", async () => {
  await i18n.changeLanguage("zh-CN");
  const { target, baseline } = scenario("product", false);
  const before = simulate("product", false, baseline, "normal");
  const swapped = { owned: baseline.listing, listing: baseline.owned };
  const report = (mode: "normal" | "partial" | "stale") => (
    <MeasurementImpact
      target={target}
      samples={simulate("product", false, swapped, mode)}
      baseline={before}
      simulation
    />
  );
  const view = render(report("normal"));
  fireEvent.click(screen.getByText("新增推荐 2 次 · 流失 2 次"));
  const answers = () =>
    view.container.querySelectorAll(".recommendation-changes blockquote");
  await waitFor(() => expect(answers()).toHaveLength(4));
  expect(answers()[0]).toHaveTextContent(target.name);
  view.rerender(report("partial"));
  expect(screen.getByText("新增推荐 1 次 · 流失 1 次")).toBeVisible();
  expect(answers()).toHaveLength(2);
  view.rerender(report("stale"));
  expect(screen.queryByText(/新增推荐/)).toBeNull();
  expect(answers()).toHaveLength(0);
});

it("labels the scope of daily changes alongside an offsetting evaluation pair", async () => {
  await i18n.changeLanguage("zh-CN");
  const { target, baseline } = scenario("restaurant", false);
  const [lost, gained] = simulate("restaurant", false, baseline, "normal");
  const [afterLoss, afterGain] = simulate(
    "restaurant",
    false,
    {
      owned: baseline.listing,
      listing: baseline.owned,
    },
    "normal",
  );
  const question_binding = {
    purpose: "frozen_evaluation" as const,
    split_policy_version: "v1",
    reference: {
      question_set_id: "set",
      question_set_version_id: "v1",
      question_id: "q",
      question_revision_id: "rev",
    },
  };
  render(
    <MeasurementImpact
      target={target}
      baseline={[{ ...lost, question_binding }, gained]}
      samples={[{ ...afterLoss, question_binding }, afterGain]}
    />,
  );
  expect(screen.getByText("0 个百分点")).toBeVisible();
  expect(
    screen.getByText(/明细统计 1 对日常测量，总推荐率另含 1 对独立评估/),
  ).toBeVisible();
  fireEvent.click(screen.getByText("新增推荐 1 次 · 流失 0 次"));
  expect(
    await screen.findByText(/Dune Lab · CN · 样本 #1 · 新增/),
  ).toBeVisible();
  expect(screen.queryByText(/流失 · 上次推荐原句/)).toBeNull();
});
