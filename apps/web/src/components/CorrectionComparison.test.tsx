import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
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
const result = {
  correction_id: task.id,
  retest_report_id: "retest",
  retest_target_id: retest.target_id,
  assessed_at: "2026-01-03T10:00:00Z",
  verdict: "corrected",
  reason: "Compared with the catalog.",
  evidence_quote: mention(retest).description_quote,
};
const http = vi.fn();
const onAsk = vi.fn();
let notes = [task];
vi.mock("./ReportCorrection", () => ({
  useReportCorrections: () => ({
    queryKey: ["measurement-corrections", "tenant", "project", "baseline"],
    path: "/projects/project/measurement-corrections",
    tasks: {
      data: [
        ...notes,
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
beforeEach(() => {
  notes = [task];
  onAsk.mockClear();
  vi.stubGlobal(
    "fetch",
    http.mockReset().mockImplementation(async () => Response.json([])),
  );
});
afterEach(async () => {
  cleanup();
  vi.unstubAllGlobals();
  setCsrfToken(undefined);
  await i18n.changeLanguage("zh-CN");
});

function show(sample: typeof current, { canWrite = true, saved = true } = {}) {
  const client = new QueryClient();
  const { matched } = compareMeasurements([previous], [sample], target);
  const view = (report: string) => (
    <QueryClientProvider client={client}>
      <CorrectionComparison
        tenantId="tenant"
        projectId="project"
        reportId="baseline"
        retestReportId={saved ? report : undefined}
        canWrite={canWrite}
        onAsk={onAsk}
        at={(time) => time}
        target={target}
        original={[previous]}
        pairs={matched}
      />
    </QueryClientProvider>
  );
  const { rerender } = render(view("retest"));
  const summary = screen.queryByText(
    /核对 \d+ 条纠错建议与同题回答|Compare 1 correction/,
  );
  if (summary) fireEvent.click(summary);
  return (report: string) => rerender(view(report));
}

it.each([
  ["2025-12-31T23:00:00Z", "记录建议时已有的回答"],
  [task.created_at, "记录建议时已有的回答"],
  ["2026-01-01T01:00:00Z", "记录建议后的回答"],
])("distinguishes observation timing at %s", async (observed_at, label) => {
  show({ ...current, observation: { ...current.observation!, observed_at } });
  expect(screen.getByText(label)).toBeVisible();
  if (label === "记录建议后的回答")
    expect(await screen.findByRole("button")).toBeVisible();
  else expect(screen.queryByRole("button")).toBeNull();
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
    await screen.findByRole("button", { name: "用 AI 核对复测结果" }),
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
  expect(http).not.toHaveBeenCalled();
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
    expect(http).toHaveBeenCalledTimes(options.saved === false ? 0 : 1);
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

it("skips the list if no suggestion belongs to the selected subject and question", () => {
  notes = [];
  show(retest);
  expect(screen.queryByRole("article")).toBeNull();
  expect(http).not.toHaveBeenCalled();
});

it("restores only matching checks for a reader in one scoped GET", async () => {
  notes = [task, { ...task, id: "another" }];
  http.mockResolvedValueOnce(
    Response.json([
      { ...result, correction_id: "unrelated", reason: "Wrong note" },
      { ...result, retest_report_id: "other", reason: "Wrong report" },
      { ...result, retest_target_id: "other", reason: "Wrong answer" },
      result,
      {
        ...result,
        correction_id: "another",
        verdict: "still_inaccurate",
        reason: "Price differs.",
      },
    ]),
  );
  show(retest, { canWrite: false });
  expect(await screen.findByText("AI 核对：已纠正")).toBeVisible();
  expect(screen.getByText("AI 核对：仍有偏差")).toBeVisible();
  expect(screen.getByText(result.reason)).toBeVisible();
  expect(screen.getByText("Price differs.")).toBeVisible();
  expect(screen.getAllByText(result.evidence_quote)).toHaveLength(2);
  expect(screen.getAllByText(`核对时间：${result.assessed_at}`)).toHaveLength(
    2,
  );
  expect(screen.queryByText(/^Wrong /)).toBeNull();
  expect(screen.queryByRole("button")).toBeNull();
  expect(http).toHaveBeenCalledTimes(1);
  expect(http).toHaveBeenCalledWith(
    "/api/v1/projects/project/measurement-corrections/assess?report_id=baseline&retest_report_id=retest&tenant_id=tenant&project_id=project",
    expect.objectContaining({ method: "GET" }),
  );
});

it("retries a failed read without offering to run the model again", async () => {
  http
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockResolvedValueOnce(Response.json([result]));
  show(retest);
  const reload = await screen.findByRole("button", {
    name: "重新读取核对结果",
  });
  expect(screen.queryByText("用 AI 核对复测结果")).toBeNull();
  fireEvent.click(reload);
  expect(await screen.findByText(result.reason)).toBeVisible();
  expect(screen.getByRole("button", { name: "追问这条结论" })).toBeVisible();
  expect(http.mock.calls.map(([, init]) => init.method)).toEqual([
    "GET",
    "GET",
  ]);
});

it.each([
  ["corrected", "AI 核对：已纠正"],
  ["still_inaccurate", "AI 核对：仍有偏差"],
  ["insufficient_evidence", "AI 核对：证据不足"],
])("checks the saved pair only on demand: %s", async (verdict, label) => {
  setCsrfToken("fixture");
  show(retest);
  const button = await screen.findByRole("button", {
    name: "用 AI 核对复测结果",
  });
  expect(http).toHaveBeenCalledTimes(1);
  expect(screen.getByText(/lab-listing · Dune Lab/)).toBeVisible();
  expect(screen.getByText(retest.observation.observed_at)).toBeVisible();
  expect(screen.getByText(/依据资料 · Catalog/)).toBeVisible();
  expect(screen.getByTitle(task.source_version_id)).toHaveTextContent(
    "版本 de123456",
  );
  http.mockResolvedValueOnce(
    Response.json({
      ...result,
      verdict,
      evidence_quote:
        verdict === "insufficient_evidence" ? null : result.evidence_quote,
    }),
  );
  fireEvent.click(button);
  expect(await screen.findByText(label)).toBeVisible();
  expect(screen.getByText(result.reason)).toBeVisible();
  expect(screen.getByText(result.evidence_quote)).toBeVisible();
  expect(screen.getByText(`核对时间：${result.assessed_at}`)).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "追问这条结论" }));
  expect(onAsk).toHaveBeenCalledExactlyOnceWith({
    report_id: result.retest_report_id,
    question_target_id: result.retest_target_id,
    correction_id: task.id,
  });
  const [path, request] = http.mock.calls[1];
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
  expect(http).toHaveBeenCalledTimes(2);
});

it("keeps a pending check and its result with the original pair across switches", async () => {
  const change = show(retest);
  const button = await screen.findByRole("button");
  let finish!: (reply: Response) => void;
  http.mockReturnValueOnce(
    new Promise<Response>((resolve) => {
      finish = resolve;
    }),
  );
  fireEvent.click(button);
  expect(await screen.findByText("正在核对…")).toBeVisible();
  change("other");
  expect(
    await screen.findByRole("button", { name: "用 AI 核对复测结果" }),
  ).toBeEnabled();
  change("retest");
  expect(screen.getByRole("button")).toBeDisabled();
  finish(Response.json(result));
  expect(await screen.findByText(result.reason)).toBeVisible();
  change("other");
  expect(screen.queryByText(result.reason)).toBeNull();
  change("retest");
  expect(screen.getByText(result.reason)).toBeVisible();
  expect(http.mock.calls.map(([, init]) => init.method)).toEqual([
    "GET",
    "POST",
    "GET",
  ]);
});

it.each([
  ["zh-CN", "依据资料已更新，请用当前版本重新核实。"],
  [
    "en",
    "The source has changed. Check the claim against the current version.",
  ],
])("explains changed source versions in %s", async (language, message) => {
  await i18n.changeLanguage(language);
  http.mockResolvedValueOnce(
    Response.json([
      {
        ...result,
        verdict: "insufficient_evidence",
        reason: "source_changed",
        evidence_quote: null,
      },
    ]),
  );
  show(retest);
  expect(await screen.findByText(message)).toBeVisible();
  expect(screen.queryByText("source_changed")).toBeNull();
  expect(screen.getByRole("button")).toHaveAccessibleName(
    language === "en" ? "Ask about this finding" : "追问这条结论",
  );
});

it("allows an explicit retry after failure and shows the returned excerpt", async () => {
  await i18n.changeLanguage("en");
  show(retest);
  const button = await screen.findByRole("button", {
    name: "Check retest with AI",
  });
  http
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockResolvedValueOnce(
      Response.json({
        ...result,
        reason: "The price now matches.",
        evidence_quote: target.name,
      }),
    );
  fireEvent.click(button);
  expect(await screen.findByRole("alert")).toBeVisible();
  expect(http).toHaveBeenCalledTimes(2);
  fireEvent.click(button);
  expect(await screen.findByText("AI check: Corrected")).toBeVisible();
  expect(screen.getByText(target.name)).toBeVisible();
  expect(http).toHaveBeenCalledTimes(3);
});
