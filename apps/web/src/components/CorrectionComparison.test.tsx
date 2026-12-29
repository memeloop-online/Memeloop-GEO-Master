import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import i18n from "../i18n";
import { scenario, simulate } from "../lab/simulate";
import { setCsrfToken } from "../api/client";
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
const retest = {
  ...current,
  target_id: "retest-target",
  observation: { ...current.observation!, observed_at: "2026-01-02T00:00:00Z" },
};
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
  source_version_id: "de123456-1234-1234-1234-123456789abc",
  source_quote: "Original fact",
  suggestion: "Corrected listing",
};
vi.mock("./ReportCorrection", () => ({
  useReportCorrections: () => ({
    queryKey: ["measurement-corrections", "tenant", "project", "baseline"],
    path: "/projects/project/measurement-corrections",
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
afterEach(async () => {
  cleanup();
  vi.unstubAllGlobals();
  setCsrfToken(undefined);
  await i18n.changeLanguage("zh-CN");
});

function show(sample: typeof current, { canWrite = true, saved = true } = {}) {
  const client = new QueryClient();
  const { matched } = compareMeasurements([previous], [sample], target);
  const view = (report: string, focus = target) => (
    <QueryClientProvider client={client}>
      <CorrectionComparison
        tenantId="tenant"
        projectId="project"
        reportId="baseline"
        retestReportId={saved ? report : undefined}
        canWrite={canWrite}
        at={(time) => time}
        target={focus}
        original={[previous]}
        pairs={matched}
      />
    </QueryClientProvider>
  );
  const { rerender } = render(view("retest"));
  fireEvent.click(
    screen.getByText(/核对 1 条纠错建议与同题回答|Compare 1 correction/),
  );
  return (report: string, focus = target) => rerender(view(report, focus));
}

it.each([
  ["2025-12-31T23:00:00Z", "记录建议时已有的回答"],
  [task.created_at, "记录建议时已有的回答"],
  ["2026-01-01T01:00:00Z", "记录建议后的回答"],
])("distinguishes observation timing at %s", (observed_at, label) => {
  show({ ...current, observation: { ...current.observation!, observed_at } });
  expect(screen.getByText(label)).toBeVisible();
  expect(Boolean(screen.queryByRole("button"))).toBe(
    label === "记录建议后的回答",
  );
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
    ...retest,
    observation: { ...retest.observation, raw_answer: quote },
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
  expect(
    screen.getByRole("button", { name: "用 AI 核对复测结果" }),
  ).toBeVisible();
  expect(screen.queryByText(/^Wrong /)).toBeNull();
});
it("keeps a different model outside the matching evidence", () => {
  show({
    ...retest,
    conditions: { ...current.conditions, model: "other model" },
  });
  expect(screen.getByText(/待补充同条件/)).toBeVisible();
  expect(screen.queryByRole("button")).toBeNull();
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
    ...retest,
    mentions: {
      version: "geo.mentions.v1",
      status: "verified",
      coverage: "complete",
      items: [],
    },
  });
  expect(screen.getByText(/提及次数为 0/)).toBeVisible();
  expect(screen.queryByRole("button")).toBeNull();
});

it.each([{ canWrite: false }, { saved: false }])(
  "keeps retest evidence readable without an assessment for %o",
  (options) => {
    show(retest, options);
    expect(screen.getByText(mention(retest).description_quote)).toBeVisible();
    expect(screen.queryByRole("button")).toBeNull();
  },
);

it("shows partial quotes without offering a verdict", () => {
  show({
    ...retest,
    mentions: {
      version: "geo.mentions.v1",
      status: "verified",
      coverage: "partial",
      items: [mention(retest)],
    },
  });
  expect(screen.getByText(mention(retest).description_quote)).toBeVisible();
  expect(screen.queryByRole("button")).toBeNull();
});

it.each([
  ["corrected", "AI 核对：已纠正"],
  ["still_inaccurate", "AI 核对：仍有偏差"],
  ["insufficient_evidence", "AI 核对：证据不足"],
])("checks the saved pair only on demand: %s", async (verdict, label) => {
  const quote = mention(retest).description_quote;
  const post = vi.fn().mockResolvedValueOnce(
    Response.json({
      verdict,
      reason: "Compared with the catalog.",
      evidence_quote: verdict === "insufficient_evidence" ? null : quote,
    }),
  );
  vi.stubGlobal("fetch", post);
  setCsrfToken("fixture");
  const change = show(retest);
  expect(post).not.toHaveBeenCalled();
  expect(screen.getByText(/lab-listing · Dune Lab/)).toBeVisible();
  expect(screen.getByText(retest.observation.observed_at)).toBeVisible();
  expect(screen.getByText(/依据资料 · Catalog/)).toBeVisible();
  expect(screen.getByTitle(task.source_version_id)).toHaveTextContent(
    "版本 de123456",
  );
  fireEvent.click(screen.getByRole("button", { name: "用 AI 核对复测结果" }));
  expect(await screen.findByText(label)).toBeVisible();
  expect(screen.getByText("Compared with the catalog.")).toBeVisible();
  expect(screen.getByText(quote)).toBeVisible();
  const [path, request] = post.mock.calls[0];
  expect(path).toBe(
    "/api/v1/projects/project/measurement-corrections/assess?tenant_id=tenant&project_id=project",
  );
  expect(request.method).toBe("POST");
  expect(request.headers.get("Idempotency-Key")).toBeTruthy();
  expect(request.headers.get("X-CSRF-Token")).toBe("fixture");
  expect(JSON.parse(request.body)).toEqual({
    report_id: "baseline",
    correction_id: task.id,
    retest_report_id: "retest",
    retest_target_id: retest.target_id,
  });
  change("other");
  expect(screen.queryByText(label)).toBeNull();
  change("retest", { ...target, name: "Another item", aliases: [target.name] });
  expect(
    screen.getByRole("button", { name: "用 AI 核对复测结果" }),
  ).toBeVisible();
  change("retest");
  expect(screen.getByText(label)).toBeVisible();
  expect(post).toHaveBeenCalledTimes(1);
});

it.each([
  ["zh-CN", "依据资料已更新，请用当前版本重新核实。"],
  [
    "en",
    "The source has changed. Check the claim against the current version.",
  ],
])("explains changed source versions in %s", async (language, message) => {
  await i18n.changeLanguage(language);
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValueOnce(
      Response.json({
        verdict: "insufficient_evidence",
        reason: "source_changed",
        evidence_quote: null,
      }),
    ),
  );
  show(retest);
  fireEvent.click(screen.getByRole("button"));
  expect(await screen.findByText(message)).toBeVisible();
  expect(screen.queryByText("source_changed")).toBeNull();
});

it("allows an explicit retry after failure and shows the returned excerpt", async () => {
  await i18n.changeLanguage("en");
  const post = vi
    .fn()
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockResolvedValueOnce(
      Response.json({
        verdict: "corrected",
        reason: "The price now matches.",
        evidence_quote: target.name,
      }),
    );
  vi.stubGlobal("fetch", post);
  show(retest);
  const check = () =>
    fireEvent.click(
      screen.getByRole("button", { name: "Check retest with AI" }),
    );
  check();
  expect(await screen.findByRole("alert")).toBeVisible();
  expect(post).toHaveBeenCalledTimes(1);
  check();
  expect(await screen.findByText("AI check: Corrected")).toBeVisible();
  expect(screen.getByText(target.name)).toBeVisible();
  expect(post).toHaveBeenCalledTimes(2);
});
