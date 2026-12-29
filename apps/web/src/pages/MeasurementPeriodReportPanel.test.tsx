import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { FluentProvider, webLightTheme } from "@fluentui/react-components";
import { MemoryRouter, useLocation } from "react-router-dom";
import * as api from "../api/measurementReports";
import * as http from "../api/client";
import * as sources from "../api/citationInsights";
import { decodeVerifiedRecommendations } from "../api/recommendations";
import type { MeasurementTarget } from "../api/projects";
import * as csv from "./measurementReportsCsv";
import type { MeasurementReportExportInput } from "./measurementReportExport";
import { MeasurementPeriodReportPanel } from "./MeasurementPeriodReportPanel";
import { scenario, simulate } from "../lab/simulate";
import i18n from "../i18n";

const pdf = vi.hoisted(() => ({
  download:
    vi.fn<
      (
        input: MeasurementReportExportInput,
        options?: { signal?: AbortSignal },
      ) => Promise<void>
    >(),
  importGate: null as Promise<void> | null,
  importStarted: false,
}));
vi.mock("./measurementReportsPdf", async () => {
  pdf.importStarted = true;
  await pdf.importGate;
  return { downloadMeasurementReportPdf: pdf.download };
});

const auth = vi.hoisted(() => ({ role: "member" }));
const focus = vi.hoisted(() => ({
  name: "",
  targets: null as MeasurementTarget[] | null,
}));
vi.mock("../api/projects", () => ({
  useProjectQuery: () => ({
    data: {
      revision: 1,
      settings: {
        brand_name: "Enterprise",
        competitors: [],
        measurement_targets:
          focus.targets ??
          (focus.name
            ? [{ name: focus.name, kind: "product", aliases: [] }]
            : []),
      },
    },
    isPending: false,
  }),
  useUpdateProjectMutation: () => ({ isPending: false, mutateAsync: vi.fn() }),
}));
vi.mock("../auth/AuthProvider", () => ({
  useAuth: () => ({
    session: {
      user: { id: "user" },
      operator: { id: "operator" },
      memberships: [{ tenant_id: "tenant", role: auth.role }],
    },
  }),
}));
const preview: api.MeasurementPeriodPreview = {
  kind: "measurement_period_preview",
  project_id: "project",
  report_timezone: "UTC",
  report_window_start_at: "2026-10-01T00:00:00Z",
  report_window_end_at: "2026-10-08T00:00:00Z",
  evidence_as_of: "2026-10-08T00:00:00Z",
  generated_at: "2026-10-08T00:00:00Z",
  input_hash: "hash",
  coverage: {
    planned: 1,
    counts: { unknown: 1 },
    observed_live: 0,
    grounded_saved_analysis: 1,
  },
  samples: [
    {
      plan_id: "plan",
      target_id: "target",
      attempt_id: "attempt",
      comparison_key:
        "provider-a|model-a|consumer_web|web_search|v1|ad_hoc.v1|US|en",
      conditions: {
        question: "Which lamp suits camping?",
        provider: "provider-a",
        model: "model-a",
        surface: "consumer_web",
        search_mode: "web_search",
        protocol_version: "v1",
        question_set_version: "ad_hoc.v1",
        market: "US",
        language: "en",
        sample_ordinal: 1,
      },
      scheduled_at: "2026-10-02T00:00:00Z",
      original_status: "unknown",
      observed_live: false,
      observation: {
        raw_answer: "Saved response answer",
        citations: ["https://example.org/evidence", "javascript:alert(1)"],
        observed_at: "2026-10-02T00:00:00Z",
        received_at: "2026-10-02T00:01:00Z",
        provenance: {
          revision_id: "analysis-revision",
          source: { kind: "capture", capture_id: "capture" },
          source_sha256: "digest",
          observed_at: "2026-10-02T00:00:00Z",
          analyzed_at: "2026-10-03T00:00:00Z",
          actual_model: "analysis-model",
          config_revision: 1,
          parser_version: "parser",
          prompt_version: "prompt",
        },
      },
    },
  ],
};
const saved: api.MeasurementPeriodReport = {
  ...preview,
  kind: "measurement_period",
  report_id: "report",
  revision: 2,
  correction_of: "older-report",
};
const selectedTargetId = "66666666-7777-4888-8999-000000000000";
const otherTargetId = "99999999-aaaa-4bbb-8ccc-dddddddddddd";
const scopedPreview: api.MeasurementPeriodPreview = {
  ...preview,
  samples: [
    { ...preview.samples[0], target_id: selectedTargetId },
    {
      ...preview.samples[0],
      target_id: otherTargetId,
      conditions: {
        ...preview.samples[0].conditions,
        question: "Which desk suits a small room?",
      },
    },
  ],
};
function LocationProbe() {
  const location = useLocation();
  return (
    <output
      data-testid="report-location"
      data-focus={location.state?.measurementFocus}
      data-action={location.state?.pageAction}
      data-quote={location.state?.verifyMention?.description_quote}
    >
      {location.pathname}
      {location.search}
    </output>
  );
}
function setup(
  input: api.MeasurementPeriodPreview = preview,
  reports: api.MeasurementPeriodReportSummary[] = [],
  questionSet?: api.MeasurementReportQuestionSet,
  layout: { embedded?: boolean; showFocusSettings?: boolean } = {},
) {
  const load = vi
    .spyOn(api, "getMeasurementReportPreview")
    .mockResolvedValue(input);
  const list = vi
    .spyOn(api, "listMeasurementReports")
    .mockResolvedValue({ items: reports });
  const detail = vi.spyOn(api, "getMeasurementReport").mockResolvedValue(saved);
  const save = vi.spyOn(api, "saveMeasurementReport").mockResolvedValue(saved);
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const rendered = render(
    <FluentProvider theme={webLightTheme}>
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <MeasurementPeriodReportPanel
            tenantId="tenant"
            projectId="project"
            questionSet={questionSet}
            {...layout}
          />
          <LocationProbe />
        </MemoryRouter>
      </QueryClientProvider>
    </FluentProvider>,
  );
  return { load, list, detail, save, client, unmount: rendered.unmount };
}
it("shows the observed terms beside the selected answer even without a tracked target", async () => {
  const sample = preview.samples[0];
  setup({
    ...preview,
    samples: [{ ...sample, search_queries: ["camping lights"] }],
  });
  const terms = await screen.findByText("AI 实际检索词：camping lights");
  expect(terms).toBeVisible();
  expect(terms.closest(".measurement-report-sample")).toHaveTextContent(
    sample.conditions.question,
  );
});

it("compares only earlier reports with the same scope and opens baseline evidence on demand", async () => {
  const { target, baseline, suggested } = scenario("restaurant", false);
  focus.targets = [target];
  const previous = {
    ...saved,
    report_window_start_at: "2026-09-24T00:00:00Z",
    report_window_end_at: preview.report_window_start_at,
    samples: simulate("restaurant", false, baseline, "normal"),
  };
  const { detail, save } = setup(
    { ...preview, samples: simulate("restaurant", false, suggested, "normal") },
    [
      previous,
      { ...saved, report_id: "overlap" },
      { ...previous, report_id: "other", project_id: "other" },
    ],
  );
  detail.mockResolvedValue(previous);
  const select = await screen.findByRole("combobox", { name: "对比早期报告" });
  expect(within(select).getAllByRole("option")).toHaveLength(2);
  expect(detail).not.toHaveBeenCalled();
  fireEvent.change(select, { target: { value: previous.report_id } });
  expect(await screen.findByText("+66.7 个百分点")).toBeVisible();
  expect(detail).toHaveBeenCalledWith("tenant", "project", previous.report_id);
  expect(save).not.toHaveBeenCalled();
});

it("opens the second saved finding for the same retest answer using only its IDs", async () => {
  focus.name = "Sample lamp";
  const previous = {
    ...saved,
    report_window_start_at: "2026-09-24T00:00:00Z",
    report_window_end_at: preview.report_window_start_at,
    samples: [{ ...preview.samples[0], target_id: otherTargetId }],
  };
  const retest = {
    ...saved,
    report_id: "11111111-2222-4333-8444-555555555555",
    samples: [{ ...preview.samples[0], target_id: selectedTargetId }],
  };
  const ids = ["a".repeat(64), "b".repeat(64)];
  const { detail, save } = setup(preview, [retest, previous]);
  detail.mockResolvedValueOnce(retest).mockResolvedValueOnce(previous);
  const requests = vi
    .spyOn(http, "apiFetch")
    .mockImplementation(async (path) => {
      if (path.includes("measurement-corrections/assess?"))
        return ids.map((correction_id) => ({
          correction_id,
          retest_report_id: retest.report_id,
          retest_target_id: selectedTargetId,
          assessed_at: saved.generated_at,
          verdict: "corrected",
          reason: "Matches the catalog.",
          evidence_quote: "Saved response answer",
        }));
      if (path.includes("measurement-corrections?"))
        return ids.map((id) => ({
          id,
          target_id: otherTargetId,
          name: focus.name,
          kind: "product",
          created_at: previous.report_window_end_at,
          source_name: "Catalog",
          source_version_id: "version",
          source_quote: "New wording",
          description_quote: "Old wording",
        }));
      return { items: [] };
    });
  await openReportDetails();
  fireEvent.change(screen.getByLabelText("报告时间"), {
    target: { value: retest.report_id },
  });
  await screen.findByText("报告版本 2");
  fireEvent.change(screen.getByLabelText("对比早期报告"), {
    target: { value: previous.report_id },
  });
  fireEvent.click(await screen.findByText("核对 2 条纠错建议与同题回答"));
  const buttons = await screen.findAllByRole("button", {
    name: "追问这条结论",
  });
  fireEvent.click(buttons[1]);
  await waitFor(() =>
    expect(screen.getByTestId("report-location").textContent).toBe(
      `/app/tenant/project/chat?measurementReport=${retest.report_id}&measurementQuestionTarget=${selectedTargetId}&measurementCorrection=${ids[1]}`,
    ),
  );
  expect(save).not.toHaveBeenCalled();
  expect(requests.mock.calls.some(([, init]) => init?.method === "POST")).toBe(
    false,
  );
});

it("shows the rates for ad hoc questions directly from their selected answers", async () => {
  const { target, suggested } = scenario("product", false);
  focus.targets = [target];
  const [named, open] = simulate("product", false, suggested, "normal");
  setup({
    ...preview,
    samples: [
      {
        ...named,
        conditions: { ...named.conditions, question: `${target.name}怎么样？` },
        named_entities: [target],
      },
      { ...open, named_entities: [] },
    ],
  });
  expect(
    (await screen.findByText("主动推荐率")).nextElementSibling,
  ).toHaveTextContent("100% (1/1)");
  expect(
    screen.getByText("点名后的推荐率").nextElementSibling,
  ).toHaveTextContent("100% (1/1)");
  expect(screen.getByText("总推荐率").nextElementSibling).toHaveTextContent(
    "100% (2/2)",
  );
});

it.each(["preview", "saved", "changed"])(
  "checks the selected answer against company knowledge from a %s report",
  async (mode) => {
    const { target, suggested } = scenario("product", false);
    focus.targets = [target];
    const [row, other] = simulate("product", false, suggested, "normal");
    const selected = {
      ...row,
      target_id: selectedTargetId,
      conditions: { ...row.conditions, question_set_version: "ad_hoc.v1" },
    };
    const samples = [selected, { ...other, target_id: otherTargetId }];
    const { save, detail } = setup({ ...preview, samples }, [saved]);
    detail.mockResolvedValue({ ...saved, samples });
    save.mockResolvedValue({
      ...saved,
      samples:
        mode === "changed"
          ? [{ ...selected, attempt_id: "replacement" }, samples[1]]
          : samples,
    });
    if (mode === "saved") {
      await openReportDetails();
      await userEvent.selectOptions(
        screen.getByRole("combobox", { name: "报告时间" }),
        saved.report_id,
      );
      await waitFor(() => expect(detail).toHaveBeenCalled());
    }
    const button = await screen.findByRole("button", { name: "核实这条描述" });
    const quote = button
      .closest("article")!
      .querySelector("blockquote")!.textContent!;
    await userEvent.click(button);
    const location = screen.getByTestId("report-location");
    if (mode === "changed") {
      expect(await screen.findByText(/报告中的描述已更新/)).toBeVisible();
      expect(location).not.toHaveAttribute("data-quote");
      return;
    }
    await waitFor(() => expect(location).toHaveAttribute("data-quote", quote));
    expect(location.textContent).toBe(
      `/app/tenant/project/chat?measurementReport=${saved.report_id}&measurementQuestionTarget=${selectedTargetId}`,
    );
    expect(save).toHaveBeenCalledTimes(mode === "saved" ? 0 : 1);
  },
);

it.each([false, true])(
  "keeps the selected page across a report save with reordered citations: %s",
  async (reorder) => {
    const { target, baseline } = scenario("product", false);
    focus.targets = [target];
    const row = simulate("product", false, baseline, "normal")[1];
    const pick = decodeVerifiedRecommendations(row.recommendations)![0];
    const a = "https://a.example.org/item";
    const b = "https://b.example.org/item";
    const catalog = vi.spyOn(sources, "getSourceChannels").mockResolvedValue([
      {
        platform_id: "example",
        host: "b.example.org",
        path_prefix: "/item",
        host_relationship: "first_party_post",
        publication: {
          connector_availability: "available",
          account_ready: true,
          reason: null,
        },
      },
    ]);
    const sample = (urls: string[]) => ({
      ...row,
      target_id: selectedTargetId,
      attempt_id: "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee",
      observation: { ...row.observation!, citations: [a, b] },
      recommendations: {
        ...row.recommendations!,
        items: [{ ...pick, citation_urls: urls }],
      },
    });
    const first = {
      ...sample([a, b]),
      target_id: otherTargetId,
      attempt_id: "bbbbbbbb-bbbb-4ccc-8ddd-eeeeeeeeeeee",
      conditions: { ...row.conditions, question: "另一道问题" },
    };
    const { save } = setup({ ...preview, samples: [first, sample([a, b])] });
    save.mockResolvedValue({
      ...saved,
      report_id: "11111111-2222-4333-8444-555555555555",
      samples: [sample(reorder ? [b, a] : [a, b]), first],
    });
    const page = await screen.findByText("b.example.org", {
      selector: ".measurement-impact a",
    });
    const card = page.closest("article")!;
    await userEvent.click(card.closest("details")!.querySelector("summary")!);
    expect(await within(card).findByText("发布账号已连接")).toBeVisible();
    await userEvent.click(within(card).getByText("切换推荐依据 · 1/2"));
    const options = within(
      await within(card).findByRole("group", {
        name: "引用 b.example.org 的推荐依据",
      }),
    ).getAllByRole("button");
    expect(options).toHaveLength(2);
    await userEvent.click(options[1]);
    expect(
      within(card).getByText(row.conditions.question, { selector: "strong" }),
    ).toBeVisible();
    const picker = within(card).getByLabelText("跟进方式");
    expect(picker).toHaveValue("community");
    await userEvent.selectOptions(picker, "listing");
    expect(within(card).getByText(/附上官网依据/)).toBeVisible();
    expect(catalog).toHaveBeenCalledOnce();
    await userEvent.click(
      within(card).getByRole("button", { name: "问 AI 如何改进" }),
    );
    await waitFor(() =>
      expect(screen.getByTestId("report-location")).toHaveTextContent(
        `measurementCitationIndex=${reorder ? 0 : 1}`,
      ),
    );
    expect(screen.getByTestId("report-location")).not.toHaveTextContent(
      "example.org",
    );
    expect(screen.getByTestId("report-location")).toHaveTextContent(
      `measurementQuestionTarget=${selectedTargetId}`,
    );
    expect(screen.getByTestId("report-location")).toHaveAttribute(
      "data-focus",
      target.name,
    );
    expect(screen.getByTestId("report-location")).toHaveAttribute(
      "data-action",
      "listing",
    );
  },
);

it("keeps a saved correction when an older list finishes after the write", async () => {
  const { target, suggested } = scenario("product", false);
  focus.targets = [target];
  const [row] = simulate("product", false, suggested, "normal");
  const sample = {
    ...row,
    conditions: { ...row.conditions, question_set_version: "ad_hoc.v1" },
  };
  const { client, detail } = setup({ ...preview, samples: [sample] }, [saved]);
  detail.mockResolvedValue({ ...saved, samples: [sample] });
  let finish!: (rows: never[]) => void;
  const delayed = new Promise<never[]>((resolve) => {
    finish = resolve;
  });
  let reads = 0;
  vi.spyOn(http, "apiFetch").mockImplementation(async (path, options) => {
    if (path.includes("measurement-corrections")) {
      if (options?.method === "POST") {
        const data = options.body as { mention_index: number };
        const item = (sample.mentions as { items: object[] }).items[
          data.mention_index
        ];
        return { ...data, ...item, id: "saved", source_name: "Catalog" };
      }
      return reads++ ? delayed : [];
    }
    if (path === "/knowledge/sources")
      return {
        items: [
          {
            source_id: "source",
            current_version_id: "version",
            name: "Catalog",
            state: "active",
            purpose: "public",
            kind: "text",
          },
        ],
      };
    if (path.endsWith("/content"))
      return { source_version_id: "version", text: "Updated listing" };
    return { items: [] };
  });
  await openReportDetails();
  await userEvent.selectOptions(
    screen.getByRole("combobox", { name: "报告时间" }),
    saved.report_id,
  );
  await userEvent.click(
    await screen.findByRole("button", { name: "描述纠错" }),
  );
  await userEvent.click(
    await screen.findByRole("button", { name: "引用选段或全文" }),
  );
  const refresh = client.refetchQueries({
    queryKey: ["measurement-corrections"],
  });
  await waitFor(() => expect(reads).toBe(2));
  await userEvent.click(screen.getByRole("button", { name: "保存纠错建议" }));
  await screen.findByText("已记录纠错建议");
  await act(async () => {
    finish([]);
    await refresh;
  });
  expect(screen.getByText("Updated listing")).toBeVisible();
});

async function openReportDetails(language = "zh-CN") {
  const summary = await screen.findByText(
    language === "en" ? "Report details" : "报告详情",
  );
  if (!summary.parentElement!.hasAttribute("open"))
    await userEvent.click(summary);
}
beforeEach(() => {
  pdf.download.mockResolvedValue(undefined);
});
afterEach(async () => {
  auth.role = "member";
  focus.name = "";
  focus.targets = null;
  cleanup();
  vi.restoreAllMocks();
  pdf.download.mockReset();
  await i18n.changeLanguage("zh-CN");
});
describe("cycle-free measurement report", () => {
  it.each([undefined, true, false])(
    "keeps embedded focus settings unless explicitly hidden (%s)",
    async (showFocusSettings) => {
      setup(preview, [], undefined, { embedded: true, showFocusSettings });
      await screen.findByText("报告详情");
      if (showFocusSettings === false) {
        expect(screen.queryByLabelText("关注对象")).not.toBeInTheDocument();
      } else {
        expect(screen.getAllByLabelText("关注对象")).toHaveLength(1);
        expect(screen.getByLabelText("关注对象")).toBeVisible();
        expect(
          screen.getByRole("button", { name: "设置关注对象" }),
        ).toBeVisible();
      }
      expect(
        screen.queryByRole("heading", { name: "话题测量报告" }),
      ).not.toBeInTheDocument();
    },
  );

  it("captures PDF evidence, question, target aliases and language before loading the renderer", async () => {
    await i18n.changeLanguage("en");
    let releaseImport!: () => void;
    pdf.importGate = new Promise<void>((resolve) => {
      releaseImport = resolve;
    });
    const input = structuredClone(scopedPreview);
    focus.targets = [
      { name: "Example lamp", kind: "product", aliases: [] },
      { name: "Example tent", kind: "product", aliases: ["Tent alias"] },
    ];
    const { load, list, detail, save } = setup(input);
    await userEvent.selectOptions(
      await screen.findByRole("combobox", { name: "View tracked item" }),
      JSON.stringify(["product", "Example tent"]),
    );
    const question = input.samples[1].conditions.question;
    await userEvent.selectOptions(
      screen.getByRole("combobox", { name: "AI measurement question" }),
      question,
    );
    const expected = structuredClone({
      report: input,
      view: { question, target: focus.targets[1] },
      locale: "en",
    });
    await userEvent.click(screen.getByRole("button", { name: "Download PDF" }));
    await waitFor(() => expect(pdf.importStarted).toBe(true));
    expect(pdf.download).not.toHaveBeenCalled();
    expect(
      screen.getByRole("button", { name: "Generating PDF…" }),
    ).toBeDisabled();
    input.samples[0].conditions.question = "Later question";
    focus.targets[1].aliases.push("Later alias");
    await userEvent.selectOptions(
      screen.getByRole("combobox", { name: "AI measurement question" }),
      "",
    );
    await act(async () => {
      await i18n.changeLanguage("zh-CN");
    });
    await act(async () => releaseImport());
    await waitFor(() => expect(pdf.download).toHaveBeenCalledTimes(1));
    expect(pdf.download.mock.calls[0][0]).toEqual(expected);
    expect(pdf.download.mock.calls[0][0].report).not.toBe(input);
    expect(pdf.download.mock.calls[0][0].view.target).not.toBe(
      focus.targets[1],
    );
    expect(pdf.download.mock.calls[0][1]?.signal?.aborted).toBe(false);
    expect(save).not.toHaveBeenCalled();
    expect(load).toHaveBeenCalledTimes(1);
    expect(list).toHaveBeenCalledTimes(1);
    expect(detail).not.toHaveBeenCalled();
  });

  it.each([
    { alreadySaved: false, language: "en" },
    { alreadySaved: true, language: "en" },
    { alreadySaved: false, language: "zh-CN" },
    { alreadySaved: true, language: "zh-CN" },
  ] as const)(
    "downloads the displayed PDF for read-only viewers without targets or writes: saved=$alreadySaved, locale=$language",
    async ({ alreadySaved, language }) => {
      auth.role = "viewer";
      await i18n.changeLanguage(language);
      const { load, list, detail, save } = setup(
        preview,
        alreadySaved ? [saved] : [],
      );
      if (alreadySaved) {
        await openReportDetails(language);
        await userEvent.selectOptions(
          screen.getByRole("combobox", {
            name: language === "en" ? "Report period" : "报告时间",
          }),
          saved.report_id,
        );
        await screen.findByText(
          language === "en" ? "Report revision 2" : "报告版本 2",
        );
      }
      await userEvent.click(
        await screen.findByRole("button", {
          name: language === "en" ? "Download PDF" : "下载 PDF",
        }),
      );
      await waitFor(() => expect(pdf.download).toHaveBeenCalledTimes(1));
      expect(pdf.download.mock.calls[0][0]).toEqual({
        report: alreadySaved ? saved : preview,
        view: { question: null, target: null },
        locale: language,
      });
      expect(save).not.toHaveBeenCalled();
      expect(load).toHaveBeenCalledTimes(1);
      expect(list).toHaveBeenCalledTimes(1);
      expect(detail).toHaveBeenCalledTimes(alreadySaved ? 1 : 0);
    },
  );

  it.each(["en", "zh-CN"])(
    "prevents duplicate PDF downloads, localizes failures and allows retry in %s",
    async (language) => {
      await i18n.changeLanguage(language);
      let fail!: (error: Error) => void;
      pdf.download.mockImplementationOnce(
        () =>
          new Promise<void>((_resolve, reject) => {
            fail = reject;
          }),
      );
      const { save } = setup();
      const button = await screen.findByRole("button", {
        name: language === "en" ? "Download PDF" : "下载 PDF",
      });
      await userEvent.click(button);
      await waitFor(() => expect(pdf.download).toHaveBeenCalledTimes(1));
      expect(button).toBeDisabled();
      await userEvent.click(button);
      expect(pdf.download).toHaveBeenCalledTimes(1);
      await act(async () => fail(new Error("Internal PDF failure")));
      expect(await screen.findByRole("alert")).toHaveTextContent(
        i18n.t("downloadFailed", { ns: "measurementReportPdf" }),
      );
      expect(
        screen.queryByText(/Internal PDF failure/),
      ).not.toBeInTheDocument();
      expect(button).toBeEnabled();
      await userEvent.click(button);
      await waitFor(() => expect(pdf.download).toHaveBeenCalledTimes(2));
      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
      expect(save).not.toHaveBeenCalled();
    },
  );

  it.each(["report", "window", "unmount"])(
    "cancels a pending PDF on %s changes without stale errors",
    async (change) => {
      let fail!: (error: Error) => void;
      pdf.download.mockImplementationOnce(
        () =>
          new Promise<void>((_resolve, reject) => {
            fail = reject;
          }),
      );
      const questionSet =
        change === "window"
          ? {
              question_set_id: "question-set",
              question_set_version_id: "version",
            }
          : undefined;
      const { unmount, save } = setup(
        { ...preview, question_set: questionSet },
        change === "window" ? [] : [saved],
        questionSet,
      );
      await userEvent.click(
        await screen.findByRole("button", { name: "下载 PDF" }),
      );
      await waitFor(() => expect(pdf.download).toHaveBeenCalledTimes(1));
      const signal = pdf.download.mock.calls[0][1]?.signal;
      expect(signal?.aborted).toBe(false);
      if (change === "unmount") unmount();
      else {
        await openReportDetails();
        if (change === "report") {
          await userEvent.selectOptions(
            screen.getByRole("combobox", { name: "报告时间" }),
            saved.report_id,
          );
          await screen.findByText("报告版本 2");
        } else {
          await userEvent.click(screen.getByText("选择报告时间范围"));
          fireEvent.change(screen.getByLabelText("开始时间（本地时间）"), {
            target: { value: "2026-10-01T00:00" },
          });
          fireEvent.change(screen.getByLabelText("结束时间（本地时间）"), {
            target: { value: "2026-10-05T00:00" },
          });
          await userEvent.click(
            screen.getByRole("button", { name: "应用时间范围" }),
          );
        }
      }
      expect(signal?.aborted).toBe(true);
      await act(async () => fail(new Error("Cancelled PDF failure")));
      expect(
        screen.queryByText(/Cancelled PDF failure/),
      ).not.toBeInTheDocument();
      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
      if (change !== "unmount") {
        const button = await screen.findByRole("button", { name: "下载 PDF" });
        expect(button).toBeEnabled();
        await userEvent.click(button);
        await waitFor(() => expect(pdf.download).toHaveBeenCalledTimes(2));
      }
      expect(save).not.toHaveBeenCalled();
    },
  );

  it("does not begin rendering when the panel unmounts during the lazy import", async () => {
    const { unmount } = setup();
    const button = await screen.findByRole("button", { name: "下载 PDF" });
    act(() => {
      fireEvent.click(button);
      unmount();
    });
    await vi.dynamicImportSettled();
    expect(pdf.download).not.toHaveBeenCalled();
  });

  it("clears a failed PDF state when another report is selected", async () => {
    pdf.download.mockRejectedValueOnce(new Error("Download unavailable"));
    setup(preview, [saved]);
    await userEvent.click(
      await screen.findByRole("button", { name: "下载 PDF" }),
    );
    await screen.findByRole("alert");
    await openReportDetails();
    await userEvent.selectOptions(
      screen.getByRole("combobox", { name: "报告时间" }),
      saved.report_id,
    );
    await screen.findByText("报告版本 2");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "下载 PDF" })).toBeEnabled();
  });

  it.each([
    { alreadySaved: false, language: "en" },
    { alreadySaved: true, language: "en" },
    { alreadySaved: false, language: "zh-CN" },
    { alreadySaved: true, language: "zh-CN" },
  ] as const)(
    "exports the displayed report and selected view without writes: saved=$alreadySaved, locale=$language",
    async ({ alreadySaved, language }) => {
      await i18n.changeLanguage(language);
      const input = structuredClone(scopedPreview);
      const result: api.MeasurementPeriodReport = {
        ...structuredClone(saved),
        samples: structuredClone(input.samples),
        report_id: "displayed-report",
        revision: 7,
      };
      focus.targets = [
        { name: "Example lamp", kind: "product", aliases: [] },
        { name: "Example tent", kind: "product", aliases: ["Tent alias"] },
      ];
      const download = vi
        .spyOn(csv, "downloadMeasurementReportCsv")
        .mockImplementation(() => {});
      const { load, list, detail, save } = setup(
        input,
        alreadySaved ? [result] : [],
      );
      detail.mockResolvedValue(result);
      if (alreadySaved) {
        await openReportDetails(language);
        await userEvent.selectOptions(
          screen.getByRole("combobox", {
            name: language === "en" ? "Report period" : "报告时间",
          }),
          result.report_id,
        );
        await screen.findByRole("link", {
          name:
            language === "en"
              ? "Analyze this report with AI"
              : "用 AI 分析这份报告",
        });
      }
      await userEvent.selectOptions(
        await screen.findByRole("combobox", {
          name: language === "en" ? "View tracked item" : "查看关注对象",
        }),
        JSON.stringify(["product", "Example tent"]),
      );
      const question = input.samples[1].conditions.question;
      await userEvent.selectOptions(
        screen.getByRole("combobox", {
          name: language === "en" ? "AI measurement question" : "AI 测量问题",
        }),
        question,
      );
      await userEvent.click(
        screen.getByRole("button", {
          name: language === "en" ? "Download measurement CSV" : "下载测量 CSV",
        }),
      );
      expect(download).toHaveBeenCalledTimes(1);
      const captured = download.mock.calls[0][0];
      expect(captured).toEqual({
        report: alreadySaved ? result : input,
        view: { question, target: focus.targets[1] },
        locale: language,
      });
      expect(captured.report).not.toBe(alreadySaved ? result : input);
      expect(captured.view.target).not.toBe(focus.targets[1]);
      expect(save).not.toHaveBeenCalled();
      expect(load).toHaveBeenCalledTimes(1);
      expect(list).toHaveBeenCalledTimes(1);
      expect(detail).toHaveBeenCalledTimes(alreadySaved ? 1 : 0);
      const frozen = structuredClone(captured);
      focus.targets[1].aliases.push("Later alias");
      input.samples[0].conditions.question = "Later question";
      result.revision = 8;
      await userEvent.selectOptions(
        screen.getByRole("combobox", {
          name: language === "en" ? "AI measurement question" : "AI 测量问题",
        }),
        "",
      );
      await act(async () => {
        await i18n.changeLanguage(language === "en" ? "zh-CN" : "en");
      });
      expect(captured).toEqual(frozen);
    },
  );

  it("exports raw preview evidence for read-only viewers without configured targets or a saved ID", async () => {
    auth.role = "viewer";
    const download = vi
      .spyOn(csv, "downloadMeasurementReportCsv")
      .mockImplementation(() => {});
    const { load, list, detail, save } = setup();
    await userEvent.click(
      await screen.findByRole("button", { name: "下载测量 CSV" }),
    );
    expect(download).toHaveBeenCalledExactlyOnceWith({
      report: preview,
      view: { question: null, target: null },
      locale: "zh-CN",
    });
    expect(download.mock.calls[0][0].report).not.toHaveProperty("report_id");
    expect(save).not.toHaveBeenCalled();
    expect(load).toHaveBeenCalledTimes(1);
    expect(list).toHaveBeenCalledTimes(1);
    expect(detail).not.toHaveBeenCalled();
  });

  it("does not offer an export for a report outside the current project", async () => {
    const download = vi
      .spyOn(csv, "downloadMeasurementReportCsv")
      .mockImplementation(() => {});
    setup({ ...preview, project_id: "other-project" });
    await screen.findByRole("alert");
    expect(
      screen.queryByRole("button", { name: "下载测量 CSV" }),
    ).not.toBeInTheDocument();
    expect(download).not.toHaveBeenCalled();
    expect(
      screen.queryByRole("button", { name: "下载 PDF" }),
    ).not.toBeInTheDocument();
    expect(pdf.download).not.toHaveBeenCalled();
  });

  it("keeps export selection aligned with current target aliases and removal fallback", async () => {
    focus.targets = [
      { name: "Example lamp", kind: "product", aliases: [] },
      { name: "Example tent", kind: "product", aliases: ["Old alias"] },
    ];
    const download = vi
      .spyOn(csv, "downloadMeasurementReportCsv")
      .mockImplementation(() => {});
    setup(structuredClone(scopedPreview));
    await userEvent.selectOptions(
      await screen.findByRole("combobox", { name: "查看关注对象" }),
      JSON.stringify(["product", "Example tent"]),
    );
    focus.targets = [
      focus.targets[0],
      { ...focus.targets[1], aliases: ["Current alias"] },
    ];
    await userEvent.selectOptions(
      screen.getByRole("combobox", { name: "AI 测量问题" }),
      scopedPreview.samples[1].conditions.question,
    );
    await userEvent.click(screen.getByRole("button", { name: "下载测量 CSV" }));
    expect(download.mock.calls[0][0].view.target).toEqual(focus.targets[1]);
    focus.targets = [focus.targets[0]];
    await userEvent.selectOptions(
      screen.getByRole("combobox", { name: "AI 测量问题" }),
      "",
    );
    expect(screen.getByRole("combobox", { name: "查看关注对象" })).toHaveValue(
      JSON.stringify(["product", "Example lamp"]),
    );
    await userEvent.click(screen.getByRole("button", { name: "下载测量 CSV" }));
    expect(download.mock.calls[1][0].view.target).toEqual(focus.targets[0]);
  });

  it("does not export cached evidence hidden after a report refresh fails", async () => {
    const download = vi
      .spyOn(csv, "downloadMeasurementReportCsv")
      .mockImplementation(() => {});
    const { load } = setup();
    await screen.findByRole("button", { name: "下载测量 CSV" });
    load.mockRejectedValue(new Error("Read failed"));
    await userEvent.click(screen.getByRole("button", { name: "刷新测量报告" }));
    await screen.findByRole("alert");
    expect(
      screen.queryByRole("button", { name: "下载测量 CSV" }),
    ).not.toBeInTheDocument();
    expect(download).not.toHaveBeenCalled();
    expect(
      screen.queryByRole("button", { name: "下载 PDF" }),
    ).not.toBeInTheDocument();
    expect(pdf.download).not.toHaveBeenCalled();
  });

  it.each(["en", "zh-CN"])(
    "localizes download failure without exposing error details in %s",
    async (language) => {
      await i18n.changeLanguage(language);
      vi.spyOn(csv, "downloadMeasurementReportCsv").mockImplementation(() => {
        throw new Error("Internal download failure");
      });
      const { save } = setup();
      await userEvent.click(
        await screen.findByRole("button", {
          name: language === "en" ? "Download measurement CSV" : "下载测量 CSV",
        }),
      );
      expect(await screen.findByRole("alert")).not.toHaveTextContent(
        "Internal download failure",
      );
      expect(save).not.toHaveBeenCalled();
    },
  );

  it.each([
    { alreadySaved: false, failedStart: "none", next: "recommendation" },
    { alreadySaved: true, failedStart: "none", next: "recommendation" },
    { alreadySaved: false, failedStart: "card", next: "recommendation" },
    { alreadySaved: false, failedStart: "report", next: "recommendation" },
    { alreadySaved: false, failedStart: "card", next: "whole-report" },
    { alreadySaved: false, failedStart: "card", next: "question" },
  ])(
    "opens the selected scope: saved=$alreadySaved, prior failure=$failedStart, next=$next",
    async ({ alreadySaved, failedStart, next }) => {
      focus.name = "Example target";
      const attemptId = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
      const selectedAttemptId = alreadySaved
        ? "bbbbbbbb-cccc-4ddd-8eee-ffffffffffff"
        : attemptId;
      const sampleTargetId = alreadySaved ? selectedTargetId : otherTargetId;
      const reportId = "11111111-2222-4333-8444-555555555555";
      const sample = (targetId: string, reason: string) => ({
        ...preview.samples[0],
        target_id: targetId,
        attempt_id: attemptId,
        recommendations: {
          version: "geo.recommendations.v2",
          status: "verified",
          items: [
            {
              name: focus.name,
              kind: "product",
              mention_order: 3,
              rank: 2,
              reason,
              evidence_quote: reason,
              citation_urls: ["https://example.test/source"],
              brand_attribution: null,
            },
          ],
        },
      });
      const input = {
        ...preview,
        samples: [
          sample(selectedTargetId, "Earlier saved reason."),
          {
            ...sample(sampleTargetId, "Selected saved reason."),
            attempt_id: selectedAttemptId,
          },
        ],
      };
      const result = {
        ...saved,
        ...input,
        kind: "measurement_period" as const,
        report_id: reportId,
      };
      const { save, detail, load } = setup(input, alreadySaved ? [result] : []);
      save.mockResolvedValue(result);
      detail.mockResolvedValue(result);
      if (failedStart !== "none") {
        save.mockRejectedValueOnce(new Error("Unconfirmed save"));
        if (failedStart === "card") {
          const cards = await screen.findAllByRole("article", {
            name: focus.name,
          });
          const first = cards.find((element) =>
            element.textContent?.includes("Earlier saved reason."),
          )!;
          await userEvent.click(
            within(first).getByRole("button", { name: "分析改进方向" }),
          );
        } else
          await userEvent.click(
            await screen.findByRole("button", { name: "用 AI 分析这份报告" }),
          );
        await screen.findByRole("alert");
        load.mockResolvedValue({
          ...input,
          report_window_end_at: "2026-10-09T00:00:00Z",
        });
        await userEvent.click(
          screen.getByRole("button", { name: "刷新测量报告" }),
        );
        await waitFor(() => expect(load).toHaveBeenCalledTimes(2));
      }
      if (alreadySaved) {
        await openReportDetails();
        await userEvent.selectOptions(
          screen.getByRole("combobox", { name: "报告时间" }),
          reportId,
        );
        await screen.findByRole("link", { name: "用 AI 分析这份报告" });
      }
      if (next === "recommendation") {
        const cards = await screen.findAllByRole("article", {
          name: focus.name,
        });
        const card = cards.find((element) =>
          element.textContent?.includes("Selected saved reason."),
        )!;
        await userEvent.click(
          within(card).getByRole("button", { name: "分析改进方向" }),
        );
      } else {
        if (next === "question") {
          await openReportDetails();
          await userEvent.selectOptions(
            screen.getByRole("combobox", { name: "AI 测量问题" }),
            input.samples[0].conditions.question,
          );
        }
        await userEvent.click(
          screen.getByRole("button", { name: "用 AI 分析这份报告" }),
        );
      }
      const expectedQuery =
        next === "recommendation"
          ? `&measurementQuestionTarget=${sampleTargetId}&measurementAttempt=${selectedAttemptId}&measurementRecommendationKind=product&measurementRecommendationOrder=3`
          : next === "question"
            ? `&measurementQuestionTarget=${selectedTargetId}`
            : "";
      await waitFor(() =>
        expect(screen.getByTestId("report-location").textContent).toBe(
          `/app/tenant/project/chat?measurementReport=${reportId}${expectedQuery}`,
        ),
      );
      if (alreadySaved) expect(save).not.toHaveBeenCalled();
      else {
        expect(save).toHaveBeenCalledTimes(failedStart === "none" ? 1 : 2);
        for (const call of save.mock.calls)
          expect(call).toEqual(["tenant", "project", input]);
      }
      for (const privateValue of [
        focus.name,
        "Selected saved reason.",
        "https://example.test/source",
        input.samples[0].conditions.question,
      ])
        expect(screen.getByTestId("report-location")).not.toHaveTextContent(
          privateValue,
        );
    },
  );

  it.each(["missing", "renamed", "ambiguous"])(
    "does not substitute recommendation evidence when the saved occurrence is %s",
    async (state) => {
      focus.name = "Example target";
      const item = {
        name: focus.name,
        kind: "product",
        mention_order: 1,
        rank: 2,
        reason: "Saved recommendation reason.",
        evidence_quote: "Saved excerpt.",
        citation_urls: [],
        brand_attribution: null,
      };
      const input = {
        ...preview,
        samples: [
          {
            ...preview.samples[0],
            target_id: selectedTargetId,
            recommendations: {
              version: "geo.recommendations.v2",
              status: "verified",
              items: [item],
            },
          },
        ],
      };
      const { save } = setup(input);
      save.mockResolvedValue({
        ...saved,
        samples:
          state === "missing"
            ? []
            : [
                {
                  ...input.samples[0],
                  recommendations: {
                    version: "geo.recommendations.v2",
                    status: "verified",
                    items:
                      state === "renamed"
                        ? [{ ...item, name: "Different saved item" }]
                        : [item, item],
                  },
                },
              ],
      });
      const card = await screen.findByRole("article", { name: focus.name });
      await userEvent.click(
        within(card).getByRole("button", { name: "分析改进方向" }),
      );
      expect(await screen.findByRole("alert")).toHaveTextContent(
        "暂无法定位这条推荐的已保存证据",
      );
      expect(screen.getByTestId("report-location")).toHaveTextContent(/^\/$/);
    },
  );

  it("can analyze a saved recommendation when the tracked item was absent, without claiming a cause", async () => {
    focus.name = "Absent target";
    const input = {
      ...preview,
      samples: [
        {
          ...preview.samples[0],
          target_id: selectedTargetId,
          recommendations: {
            version: "geo.recommendations.v2",
            status: "verified",
            items: [
              {
                name: "Example alternative",
                kind: "brand",
                mention_order: 2,
                rank: 1,
                reason: "Saved alternative reason.",
                evidence_quote: "Saved alternative excerpt.",
                citation_urls: [],
                brand_attribution: null,
              },
            ],
          },
        },
      ],
    };
    const { save } = setup(input);
    save.mockResolvedValue({ ...saved, samples: input.samples });
    const card = await screen.findByRole("article", {
      name: "Example alternative",
    });
    await userEvent.click(within(card).getByText("查看原文依据与引用"));
    await userEvent.click(
      within(card).getByRole("button", { name: "分析改进方向" }),
    );
    await waitFor(() =>
      expect(screen.getByTestId("report-location")).toHaveTextContent(
        "measurementRecommendationKind=brand&measurementRecommendationOrder=2",
      ),
    );
    expect(save).toHaveBeenCalledExactlyOnceWith("tenant", "project", input);
  });

  it("captures the first Analyze scope independently of a failed plain save, then retains it on analysis retries", async () => {
    const { load, save } = setup(scopedPreview);
    save.mockRejectedValueOnce(new Error("Unconfirmed save"));
    await userEvent.click(
      await screen.findByRole("button", { name: "保存此范围的报告" }),
    );
    await screen.findByRole("alert");
    load.mockResolvedValue({
      ...scopedPreview,
      report_window_end_at: "2026-10-09T00:00:00Z",
    });
    await userEvent.click(screen.getByRole("button", { name: "刷新测量报告" }));
    await waitFor(() => expect(load).toHaveBeenCalledTimes(2));
    const filter = screen.getByRole("combobox", { name: "AI 测量问题" });
    await userEvent.selectOptions(
      filter,
      scopedPreview.samples[0].conditions.question,
    );
    save.mockRejectedValueOnce(new Error("Unconfirmed analysis save"));
    await userEvent.click(
      screen.getByRole("button", { name: "用 AI 分析这份报告" }),
    );
    await screen.findByRole("alert");
    await userEvent.selectOptions(
      filter,
      scopedPreview.samples[1].conditions.question,
    );
    save.mockResolvedValue({ ...saved, samples: scopedPreview.samples });
    await userEvent.click(
      screen.getByRole("button", { name: "用 AI 分析这份报告" }),
    );
    await waitFor(() =>
      expect(screen.getByTestId("report-location")).toHaveTextContent(
        `/app/tenant/project/chat?measurementReport=${saved.report_id}&measurementQuestionTarget=${selectedTargetId}`,
      ),
    );
    expect(save).toHaveBeenCalledTimes(3);
    for (const call of save.mock.calls)
      expect(call).toEqual(["tenant", "project", scopedPreview]);
  });

  it("rejects a missing selected anchor on first Analyze after an unconfirmed plain save", async () => {
    const { load, save } = setup(scopedPreview);
    save.mockRejectedValueOnce(new Error("Unconfirmed save"));
    await userEvent.click(
      await screen.findByRole("button", { name: "保存此范围的报告" }),
    );
    await screen.findByRole("alert");
    await userEvent.selectOptions(
      screen.getByRole("combobox", { name: "AI 测量问题" }),
      scopedPreview.samples[0].conditions.question,
    );
    load.mockResolvedValue({
      ...scopedPreview,
      samples: [scopedPreview.samples[1]],
    });
    await userEvent.click(screen.getByRole("button", { name: "刷新测量报告" }));
    await waitFor(() => expect(load).toHaveBeenCalledTimes(2));
    await userEvent.click(
      screen.getByRole("button", { name: "用 AI 分析这份报告" }),
    );
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "未找到所选问题",
    );
    expect(save).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("report-location")).toHaveTextContent(/^\/$/);
  });

  it("validates the newly captured Analyze anchor against the saved result after a failed plain save", async () => {
    const { save } = setup(scopedPreview);
    save.mockRejectedValueOnce(new Error("Unconfirmed save"));
    await userEvent.click(
      await screen.findByRole("button", { name: "保存此范围的报告" }),
    );
    await screen.findByRole("alert");
    await userEvent.selectOptions(
      screen.getByRole("combobox", { name: "AI 测量问题" }),
      scopedPreview.samples[0].conditions.question,
    );
    save.mockResolvedValue({ ...saved, samples: [scopedPreview.samples[1]] });
    await userEvent.click(
      screen.getByRole("button", { name: "用 AI 分析这份报告" }),
    );
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "未找到所选问题",
    );
    expect(save).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId("report-location")).toHaveTextContent(/^\/$/);
  });
  it.each([false, true])(
    "captures the selected sample before saving and retains it across uncertainty: retry=%s",
    async (retry) => {
      const reportId = "11111111-2222-4333-8444-555555555555";
      const { save } = setup(scopedPreview);
      let resolveSave!: (value: api.MeasurementPeriodReport) => void;
      let rejectSave!: (reason: Error) => void;
      save.mockImplementationOnce(
        () =>
          new Promise((resolve, reject) => {
            resolveSave = resolve;
            rejectSave = reject;
          }),
      );
      const filter = await screen.findByRole("combobox", {
        name: "AI 测量问题",
      });
      await userEvent.selectOptions(
        filter,
        scopedPreview.samples[0].conditions.question,
      );
      await userEvent.click(
        screen.getByRole("button", { name: "用 AI 分析这份报告" }),
      );
      await userEvent.selectOptions(
        filter,
        scopedPreview.samples[1].conditions.question,
      );
      const result = {
        ...saved,
        report_id: reportId,
        samples: scopedPreview.samples,
      };
      await act(async () => {
        if (retry) rejectSave(new Error("Unavailable"));
        else resolveSave(result);
      });
      if (retry) {
        expect(await screen.findByRole("alert")).toHaveTextContent(
          "保存尚未确认",
        );
        save.mockResolvedValue(result);
        await userEvent.click(
          screen.getByRole("button", { name: "用 AI 分析这份报告" }),
        );
        expect(save.mock.calls[0]).toEqual(save.mock.calls[1]);
      }
      await waitFor(() =>
        expect(screen.getByTestId("report-location")).toHaveTextContent(
          `/app/tenant/project/chat?measurementReport=${reportId}&measurementQuestionTarget=${selectedTargetId}`,
        ),
      );
      expect(screen.getByTestId("report-location")).not.toHaveTextContent(
        "Which",
      );
    },
  );

  it("does not widen the selected scope when the saved report lacks its anchor", async () => {
    const { save } = setup(scopedPreview);
    save.mockResolvedValue({ ...saved, samples: [scopedPreview.samples[1]] });
    await userEvent.selectOptions(
      await screen.findByRole("combobox", { name: "AI 测量问题" }),
      scopedPreview.samples[0].conditions.question,
    );
    await userEvent.click(
      screen.getByRole("button", { name: "用 AI 分析这份报告" }),
    );
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "已保存的报告中未找到所选问题",
    );
    expect(screen.getByTestId("report-location")).toHaveTextContent(/^\/$/);
  });

  it("retains the whole-report handoff when no question was selected at the original click", async () => {
    const { save } = setup(scopedPreview);
    let completeSave!: (value: api.MeasurementPeriodReport) => void;
    save.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          completeSave = resolve;
        }),
    );
    await userEvent.click(
      await screen.findByRole("button", { name: "用 AI 分析这份报告" }),
    );
    await userEvent.selectOptions(
      screen.getByRole("combobox", { name: "AI 测量问题" }),
      scopedPreview.samples[0].conditions.question,
    );
    await act(async () =>
      completeSave({ ...saved, samples: scopedPreview.samples }),
    );
    await waitFor(() =>
      expect(screen.getByTestId("report-location")).toHaveTextContent(
        `/app/tenant/project/chat?measurementReport=${saved.report_id}`,
      ),
    );
    expect(screen.getByTestId("report-location")).not.toHaveTextContent(
      "measurementQuestionTarget",
    );
  });

  it("does not turn a selected question into a whole-report handoff after refresh removes its samples", async () => {
    const { load, save } = setup(scopedPreview);
    await userEvent.selectOptions(
      await screen.findByRole("combobox", { name: "AI 测量问题" }),
      scopedPreview.samples[0].conditions.question,
    );
    load.mockResolvedValue({ ...preview, samples: [scopedPreview.samples[1]] });
    await userEvent.click(screen.getByRole("button", { name: "刷新测量报告" }));
    await waitFor(() => expect(load).toHaveBeenCalledTimes(2));
    await userEvent.click(
      screen.getByRole("button", { name: "用 AI 分析这份报告" }),
    );
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "未找到所选问题",
    );
    expect(save).not.toHaveBeenCalled();
    expect(screen.getByTestId("report-location")).toHaveTextContent(/^\/$/);
  });

  it.each(["zh-CN", "en"])(
    "shows one AI empty state without promising answers or hiding search in %s",
    async (language) => {
      await i18n.changeLanguage(language);
      const en = language === "en";
      if (en) focus.name = "Example lamp";
      setup({
        ...preview,
        coverage: {
          planned: 0,
          counts: {},
          observed_live: 0,
          grounded_saved_analysis: 0,
        },
        samples: [],
        search: en ? searchFixture : undefined,
      });
      expect(
        await screen.findByText(
          en
            ? "No AI measurements in this period."
            : "这段时间没有 AI 测量记录。",
        ),
      ).toBeVisible();
      expect(
        screen.queryByRole("region", {
          name: en ? "Platform recommendation comparison" : "平台推荐对比",
        }),
      ).toBeNull();
      expect(
        screen.queryByText(
          /选择临时问题或优化题|Choose an ad hoc or optimization question/,
        ),
      ).toBeNull();
      if (!en) {
        expect(
          screen.queryByRole("button", {
            name: /分析这份报告|保存此范围|下载测量 CSV|下载 PDF/,
          }),
        ).toBeNull();
      } else {
        expect(screen.getByText("Save report for this period")).toBeVisible();
      }
      if (en)
        expect(
          screen.getByRole("heading", { name: "rain gauge" }),
        ).toBeVisible();
    },
  );
  it.each(["zh-CN", "en"])(
    "keeps ad hoc evidence available and explains the evaluation scope in %s",
    async (language) => {
      await i18n.changeLanguage(language);
      const { save, detail } = setup(scopedPreview, [saved]);
      const [evaluation, temporary] = scopedPreview.samples;
      detail.mockResolvedValue({
        ...saved,
        samples: [
          {
            ...evaluation,
            question_binding: {
              purpose: "frozen_evaluation",
              split_policy_version: "v1",
              reference: {
                question_set_id: "set",
                question_set_version_id: "version",
                question_id: "question",
                question_revision_id: "revision",
              },
            },
          },
          temporary,
        ],
      });
      await openReportDetails(language);
      await userEvent.selectOptions(
        screen.getByRole("combobox", {
          name: language === "en" ? "Report period" : "报告时间",
        }),
        saved.report_id,
      );
      const filter = await screen.findByRole("combobox", {
        name: language === "en" ? "AI measurement question" : "AI 测量问题",
      });
      await userEvent.selectOptions(
        filter,
        scopedPreview.samples[0].conditions.question,
      );
      expect(
        screen.getByText(
          language === "en"
            ? /Choose an ad hoc or optimization question/
            : /选择临时问题或优化题/,
        ),
      ).toBeVisible();
      expect(
        screen.getByRole("link", {
          name:
            language === "en"
              ? "Analyze this report with AI"
              : "用 AI 分析这份报告",
        }),
      ).toHaveAttribute(
        "href",
        `/app/tenant/project/chat?measurementReport=${saved.report_id}&measurementQuestionTarget=${selectedTargetId}`,
      );
      await userEvent.click(
        screen.getByText(
          language === "en" ? "Full answer and sources" : "完整回答与引用",
        ),
      );
      expect(screen.getByText("Saved response answer")).toBeVisible();
      await userEvent.selectOptions(filter, temporary.conditions.question);
      expect(
        screen.queryByText(
          /选择临时问题或优化题|Choose an ad hoc or optimization question/,
        ),
      ).toBeNull();
      expect(save).not.toHaveBeenCalled();
    },
  );
  it.each(["zh-CN", "en"])(
    "shows answers before collapsed rank history and report management in %s",
    async (language) => {
      await i18n.changeLanguage(language);
      focus.name = "Trail light";
      setup(preview, [saved]);
      const focusPanel = screen.getByLabelText(
        language === "en" ? "Tracked targets" : "关注对象",
      );
      const trend = await screen.findByRole("region", {
        name:
          language === "en" ? "Recommendation rank history" : "推荐排名变化",
      });
      const details = screen
        .getByText(language === "en" ? "Report details" : "报告详情")
        .closest("details")!;
      const sample = screen
        .getAllByRole("heading", {
          name: "Which lamp suits camping?",
          level: 4,
        })
        .find((heading) => heading.closest(".measurement-report-sample"))!;
      for (const [before, after] of [
        [focusPanel, sample],
        [sample, trend],
        [trend, details],
      ])
        expect(
          before.compareDocumentPosition(after) &
            Node.DOCUMENT_POSITION_FOLLOWING,
        ).toBeTruthy();
      expect(trend).not.toBeVisible();
      expect(trend.closest("details")).not.toHaveAttribute("open");
      expect(details).not.toHaveAttribute("open");
      expect(
        screen.getByText(
          language === "en" ? /^Evidence as of:/ : /^数据更新至：/,
        ),
      ).not.toBeVisible();
      for (const name of language === "en"
        ? ["Save report for this period", "Analyze this report with AI"]
        : ["保存此范围的报告", "用 AI 分析这份报告"])
        expect(screen.getByRole("button", { name })).toBeVisible();
      await openReportDetails(language);
      expect(
        screen.getByRole("combobox", {
          name: language === "en" ? "AI measurement question" : "AI 测量问题",
        }),
      ).toBeVisible();
      expect(
        screen.getByRole("combobox", {
          name: language === "en" ? "Report period" : "报告时间",
        }),
      ).toBeVisible();
    },
  );

  it("shows recommendation entries immediately without a focus", async () => {
    setup({
      ...preview,
      samples: [
        {
          ...preview.samples[0],
          recommendations: {
            version: "geo.recommendations.v2",
            status: "verified",
            items: [
              {
                name: "Trail light",
                kind: "product",
                mention_order: 1,
                rank: 1,
                reason: "Compact enough for a backpack",
                evidence_quote: "Trail light is compact.",
                citation_urls: [],
                brand_attribution: null,
              },
            ],
          },
        },
      ],
    });
    const card = await screen.findByRole("article", { name: "Trail light" });
    expect(card).toBeVisible();
    expect(card.closest("details")).toBeNull();
    expect(
      within(card).getByText("Compact enough for a backpack"),
    ).toBeVisible();
    expect(screen.queryByText(/全部推荐对象/)).not.toBeInTheDocument();
  });

  it("keeps every catalog entry visible when opening one report fails", async () => {
    const invalid: api.MeasurementPeriodReportSummary = {
      report_id: "invalid-report",
      project_id: "project",
      revision: 1,
      correction_of: null,
      report_window_start_at: "2026-09-01T00:00:00Z",
      report_window_end_at: "2026-09-08T00:00:00Z",
      report_timezone: "UTC",
      evidence_as_of: "2026-09-08T00:00:00Z",
    };
    const { detail, save } = setup(preview, [saved, invalid]);
    detail.mockImplementation(async (_tenant, _project, reportId) => {
      if (reportId === invalid.report_id)
        throw new Error("Stored report is invalid");
      return saved;
    });
    await openReportDetails();
    const selector = await screen.findByRole("combobox", { name: "报告时间" });
    await userEvent.selectOptions(selector, invalid.report_id);
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "报告暂时无法读取",
    );
    expect(within(selector).getAllByRole("option")).toHaveLength(3);
    await userEvent.click(screen.getByText("已保存的测量报告"));
    expect(screen.getAllByRole("button", { name: /查看版本/ })).toHaveLength(2);
    await userEvent.selectOptions(selector, saved.report_id);
    expect(
      await screen.findByRole("heading", { name: "报告版本 2" }),
    ).toBeVisible();
    expect(detail).toHaveBeenCalledWith("tenant", "project", invalid.report_id);
    expect(detail).toHaveBeenCalledWith("tenant", "project", saved.report_id);
    expect(save).not.toHaveBeenCalled();
  });

  it("saves the exact preview once before opening a report-only AI draft link", async () => {
    const { save } = setup();
    const reportId = "00000000-0000-4000-8000-000000000076";
    save.mockResolvedValue({ ...saved, report_id: reportId });
    await userEvent.click(
      await screen.findByRole("button", { name: "用 AI 分析这份报告" }),
    );
    await waitFor(() =>
      expect(screen.getByTestId("report-location")).toHaveTextContent(
        `/app/tenant/project/chat?measurementReport=${reportId}`,
      ),
    );
    expect(save).toHaveBeenCalledExactlyOnceWith("tenant", "project", preview);
    expect(screen.getByTestId("report-location")).not.toHaveTextContent(
      preview.samples[0].conditions.question,
    );
  });

  it("keeps the report open when saving for AI analysis fails", async () => {
    const { save } = setup();
    save.mockRejectedValue(new Error("Unavailable"));
    await userEvent.click(
      await screen.findByRole("button", { name: "用 AI 分析这份报告" }),
    );
    expect(await screen.findByRole("alert")).toHaveTextContent("保存尚未确认");
    expect(screen.getByTestId("report-location")).toHaveTextContent(/^\/$/);
  });

  it("links a saved report to AI without resaving it", async () => {
    const { target } = scenario("restaurant", false);
    focus.targets = [target];
    const { save } = setup(preview, [saved]);
    await openReportDetails();
    await userEvent.selectOptions(
      await screen.findByRole("combobox", { name: "报告时间" }),
      saved.report_id,
    );
    expect(
      await screen.findByRole("link", { name: "用 AI 分析这份报告" }),
    ).toHaveAttribute(
      "href",
      `/app/tenant/project/chat?measurementReport=${saved.report_id}`,
    );
    await userEvent.click(
      screen.getByRole("link", { name: "用 AI 分析这份报告" }),
    );
    expect(screen.getByTestId("report-location")).toHaveAttribute(
      "data-focus",
      target.name,
    );
    expect(save).not.toHaveBeenCalled();
  });

  it("shows newest answers first and filters both cards and comparisons without changing saved report input", async () => {
    const base = preview.samples[0];
    const samples = [
      {
        ...base,
        target_id: "older",
        plan_id: "older",
        observation: {
          ...base.observation!,
          observed_at: "2026-10-02T00:00:00Z",
        },
      },
      {
        ...base,
        target_id: "other",
        plan_id: "other",
        conditions: {
          ...base.conditions,
          question: "Which desk suits a small room?",
        },
        observation: {
          ...base.observation!,
          observed_at: "2026-10-03T00:00:00Z",
        },
      },
      {
        ...base,
        target_id: "newer",
        plan_id: "newer",
        observation: {
          ...base.observation!,
          observed_at: "2026-10-04T00:00:00Z",
        },
      },
    ];
    const input = { ...preview, samples };
    const { save } = setup(input);
    const filter = await screen.findByRole("combobox", { name: "AI 测量问题" });
    const recordOrder = () =>
      screen
        .getAllByRole("link", { name: "查看测量记录" })
        .map((link) =>
          new URL(
            link.getAttribute("href")!,
            "http://localhost",
          ).searchParams.get("record"),
        );
    expect(recordOrder()).toEqual(["newer", "other", "older"]);
    await userEvent.selectOptions(filter, base.conditions.question);
    expect(recordOrder()).toEqual(["newer", "older"]);
    await openReportDetails();
    expect(screen.getByText(/当前问题 · 测量样本 2 项/)).toBeVisible();
    const trend = screen.getByRole("region", { name: "推荐排名变化" });
    await userEvent.click(trend.closest("details")!.querySelector("summary")!);
    expect(
      within(trend).queryByText("Which desk suits a small room?"),
    ).not.toBeInTheDocument();
    expect(
      within(trend).getByRole("heading", { name: base.conditions.question }),
    ).toBeVisible();
    expect(samples.map((sample) => sample.target_id)).toEqual([
      "older",
      "other",
      "newer",
    ]);
    await userEvent.click(
      screen.getByRole("button", { name: "保存此范围的报告" }),
    );
    await waitFor(() =>
      expect(save).toHaveBeenCalledWith("tenant", "project", input),
    );
  });
  it("preserves frozen citations and provenance for a saved sample with a blank answer", async () => {
    const observation = {
      ...preview.samples[0].observation!,
      raw_answer: " \n ",
      citations: ["https://example.org/frozen-source", "javascript:alert(1)"],
      provenance: {
        ...preview.samples[0].observation!.provenance!,
        revision_id: "frozen-analysis",
        source_sha256: "frozen-digest",
      },
    };
    const frozen = {
      ...saved,
      samples: [{ ...preview.samples[0], observation }],
    };
    const { detail } = setup(preview, [frozen]);
    detail.mockResolvedValue(frozen);
    await openReportDetails();
    await userEvent.selectOptions(
      await screen.findByRole("combobox", { name: "报告时间" }),
      frozen.report_id,
    );
    await screen.findByRole("heading", { name: "报告版本 2" });
    const raw = screen.getByText(
      (_, element) =>
        element?.tagName === "PRE" &&
        element.textContent === JSON.stringify(observation, null, 2),
    );
    expect(raw).not.toBeVisible();
    await userEvent.click(screen.getByText("1 项测量尚无回答"));
    await userEvent.click(raw.closest("details")!.querySelector("summary")!);
    expect(raw).toBeVisible();
    expect(JSON.parse(raw.textContent!)).toEqual(observation);
    const receipt = within(raw.closest("details")!);
    expect(
      receipt.getByRole("link", { name: "https://example.org/frozen-source" }),
    ).toHaveAttribute("href", "https://example.org/frozen-source");
    expect(
      receipt.queryByRole("link", { name: "javascript:alert(1)" }),
    ).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "查看测量记录" })).toHaveAttribute(
      "href",
      expect.stringContaining("analysisRevision=frozen-analysis"),
    );
  });
  it("switches between a saved snapshot and the latest preview from the report selector", async () => {
    const { detail, save } = setup(preview, [saved]);
    await openReportDetails();
    const selector = await screen.findByRole("combobox", { name: "报告时间" });
    await userEvent.selectOptions(selector, saved.report_id);
    await waitFor(() =>
      expect(detail).toHaveBeenCalledWith("tenant", "project", saved.report_id),
    );
    expect(
      await screen.findByRole("heading", { name: "报告版本 2" }),
    ).toBeVisible();
    await userEvent.selectOptions(selector, "");
    expect(
      await screen.findByRole("heading", { name: "最近七天 · 预览" }),
    ).toBeVisible();
    expect(save).not.toHaveBeenCalled();
  });
  it("leads with verified entities and reasons, keeps explicit rank distinct from mention order, and expands evidence on request", async () => {
    focus.name = "Trail light";
    setup({
      ...preview,
      samples: [
        {
          ...preview.samples[0],
          recommendations: {
            version: "geo.recommendations.v2",
            status: "verified",
            items: [
              {
                name: "Trail light",
                kind: "product",
                mention_order: 1,
                rank: null,
                reason: "Compact enough for a backpack",
                evidence_quote: "Trail light is compact.",
                citation_urls: [
                  "https://example.org/review",
                  "javascript:alert(1)",
                ],
                brand_attribution: null,
              },
            ],
          },
        },
      ],
    });
    const card = await screen.findByRole("article", { name: "Trail light" });
    expect(
      within(card).getByText("Compact enough for a backpack"),
    ).toBeVisible();
    expect(within(card).getByText("已推荐，未明确排名")).toBeVisible();
    expect(within(card).getByText("引用 1 条")).toBeVisible();
    expect(within(card).getByText("Trail light is compact.")).not.toBeVisible();
    expect(
      within(card).getByRole("button", { name: "分析改进方向" }),
    ).not.toBeVisible();
    await userEvent.click(within(card).getByText("查看原文依据与引用"));
    expect(within(card).getByText("Trail light is compact.")).toBeVisible();
    expect(within(card).getByRole("link")).toHaveAttribute(
      "href",
      "https://example.org/review",
    );
    expect(
      within(card).getByRole("button", { name: "分析改进方向" }),
    ).toBeVisible();
    expect(
      within(card).queryByText("javascript:alert(1)"),
    ).not.toBeInTheDocument();
    expect(screen.getByText("Saved response answer")).not.toBeVisible();
    const comparison = screen.getByRole("region", { name: "推荐排名变化" });
    expect(comparison).not.toBeVisible();
    expect(comparison.closest("details")).not.toHaveAttribute("open");
    expect(
      card.compareDocumentPosition(comparison) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("does not display unverified entities as recommendations", async () => {
    setup({
      ...preview,
      samples: [
        {
          ...preview.samples[0],
          recommendations: {
            version: "geo.recommendations.v2",
            status: "pending",
            items: [{ name: "Unverified product" }],
          },
        },
      ],
    });
    expect(
      await screen.findByText("暂无法确认推荐结果，可查看完整回答。"),
    ).toBeVisible();
    expect(screen.queryByText("Unverified product")).not.toBeInTheDocument();
  });
  it.each(["zh-CN", "en"])(
    "summarizes persisted answers and stably prioritizes them in %s without changing receipts",
    async (language) => {
      await i18n.changeLanguage(language);
      auth.role = "viewer";
      const base = preview.samples[0];
      const samples = [
        {
          ...base,
          plan_id: "missing-plan",
          target_id: "missing",
          observation: null,
        },
        { ...base, plan_id: "first-plan", target_id: "first" },
        {
          ...base,
          plan_id: "empty-plan",
          target_id: "empty",
          observation: { ...base.observation!, raw_answer: "  \n " },
        },
        {
          ...base,
          plan_id: "second-plan",
          target_id: "second",
          observation: {
            ...base.observation!,
            provenance: null,
            raw_answer: "Second saved answer",
          },
        },
        {
          ...base,
          plan_id: "unsupported-plan",
          target_id: "unsupported",
          original_status: "unsupported",
          observation: null,
        },
      ];
      const { save } = setup({
        ...preview,
        coverage: {
          planned: 5,
          counts: { unknown: 4, unsupported: 1 },
          observed_live: 0,
          grounded_saved_analysis: 2,
        },
        samples,
      });
      await openReportDetails(language);
      expect(
        await screen.findByText(
          language === "en" ? /Answers available: 2/ : /回答可查看 2 项/,
        ),
      ).toBeVisible();
      expect(
        screen.getByText(
          language === "en" ? /Answers unavailable: 3/ : /暂无回答 3 项/,
        ),
      ).toBeVisible();
      expect(
        screen.getByText(
          language === "en" ? /5 measurement samples/ : /测量样本 5 项/,
        ),
      ).toBeVisible();
      const links = screen.getAllByRole("link", {
        name: language === "en" ? "View measurement record" : "查看测量记录",
      });
      expect(
        links.map((link) =>
          new URL(
            link.getAttribute("href")!,
            "http://localhost",
          ).searchParams.get("record"),
        ),
      ).toEqual([
        "first-plan",
        "second-plan",
        "missing-plan",
        "empty-plan",
        "unsupported-plan",
      ]);
      expect(screen.getAllByText("Saved response answer")).toHaveLength(1);
      expect(screen.getByText("Second saved answer")).not.toBeVisible();
      for (const summary of screen.getAllByText(
        language === "en" ? "Full answer and sources" : "完整回答与引用",
      ))
        await userEvent.click(summary);
      expect(screen.getByText("Second saved answer")).toBeVisible();
      expect(
        screen.getAllByRole("link", { name: "https://example.org/evidence" }),
      ).toHaveLength(3);
      const originalCounts = screen.getByText(
        language === "en" ? "Unknown: 4" : "结果未知: 4",
      );
      expect(originalCounts).not.toBeVisible();
      await userEvent.click(
        screen.getByText(
          language === "en" ? "Original measurement results" : "原始测量结果",
        ),
      );
      expect(originalCounts).toBeVisible();
      expect(
        screen.getByText(language === "en" ? "Unsupported: 1" : "暂不支持: 1"),
      ).toBeVisible();
      const unsupportedReceipt = screen.getByText(
        language === "en"
          ? "Original measurement: Unsupported"
          : "原测量结果：暂不支持",
      );
      expect(unsupportedReceipt).not.toBeVisible();
      await userEvent.click(
        screen.getByText(
          language === "en"
            ? "3 measurements without answers"
            : "3 项测量尚无回答",
        ),
      );
      await userEvent.click(
        unsupportedReceipt.closest("details")!.querySelector("summary")!,
      );
      expect(unsupportedReceipt).toBeVisible();
      expect(
        screen.queryByRole("button", {
          name:
            language === "en"
              ? "Save report for this period"
              : "保存此范围的报告",
        }),
      ).not.toBeInTheDocument();
      expect(save).not.toHaveBeenCalled();
      expect(samples.map((sample) => sample.target_id)).toEqual([
        "missing",
        "first",
        "empty",
        "second",
        "unsupported",
      ]);
    },
  );
  it.each(["hit", "not_found_within_depth"] as const)(
    "shows the frozen %s target match for complete search evidence",
    async (matchStatus) => {
      const sample = searchFixture.samples[0];
      const evidence = sample.evidence!;
      const results = [1, 2, 3].map((rank) => ({
        ...evidence.observation.results[0],
        organic_rank: rank,
        position: rank,
        locator: `/items/${rank}`,
      }));
      setup({
        ...preview,
        search: {
          ...searchFixture,
          coverage: { planned: 1, counts: { observed: 1 } },
          samples: [
            {
              ...sample,
              cohort: {
                ...sample.cohort,
                protocol: { ...sample.cohort.protocol, requested_depth: 3 },
                target: {
                  kind: "host",
                  host:
                    matchStatus === "hit"
                      ? "example.org"
                      : "target.example.org",
                  include_subdomains: true,
                },
              },
              evidence: {
                ...evidence,
                target_match:
                  matchStatus === "hit"
                    ? { status: "hit", organic_ranks: [1, 2, 3] }
                    : { status: "not_found_within_depth", covered_depth: 3 },
                observation: {
                  ...evidence.observation,
                  status: "observed",
                  results,
                  coverage: {
                    ...evidence.observation.coverage,
                    requested_depth: 3,
                    completion: "requested_depth",
                    truncated: false,
                  },
                },
              },
            },
          ],
        },
      });
      const section = await screen.findByRole("region", { name: "传统搜索" });
      expect(
        within(section).getByText(
          matchStatus === "hit"
            ? "目标自然排名：1, 2, 3"
            : "在已覆盖的前 3 项自然结果中未找到目标。",
        ),
      ).toBeVisible();
      expect(
        within(section).queryByText(/仅有部分结果/),
      ).not.toBeInTheDocument();
    },
  );
  it.each([undefined, null])(
    "does not treat an omitted search section (%s) as zero searches",
    async (search) => {
      setup({ ...preview, search });
      const section = await screen.findByRole("region", { name: "传统搜索" });
      expect(
        within(section).getByText("此报告未纳入传统搜索数据。"),
      ).toBeVisible();
      expect(within(section).queryByText(/计划搜索/)).not.toBeInTheDocument();
      expect(
        within(section).queryByText(/暂无搜索样本/),
      ).not.toBeInTheDocument();
    },
  );
  it("distinguishes an included empty search cohort from omitted historical search", async () => {
    const { detail } = setup({
      ...preview,
      search: {
        schema_version: "v1",
        coverage: { planned: 0, counts: {} },
        samples: [],
      },
    });
    expect(await screen.findByText("这个时间范围暂无搜索样本。")).toBeVisible();
    expect(screen.getByText("计划搜索 0 项")).toBeVisible();
    await userEvent.click(
      screen.getByRole("button", { name: "保存此范围的报告" }),
    );
    await screen.findByText("报告版本 2");
    expect(detail).toHaveBeenCalled();
    expect(screen.getByText("此报告未纳入传统搜索数据。")).toBeVisible();
  });
  it("shows separate search counts, partial organic ranks, receipt basis and safe detail links", async () => {
    const { save } = setup({ ...preview, search: searchFixture });
    const section = await screen.findByRole("region", { name: "传统搜索" });
    expect(within(section).getByText("计划搜索 1 项")).toBeVisible();
    expect(screen.getByText(/计划测量 1 项/)).toHaveTextContent(
      "已核验联网回答 0 项",
    );
    expect(
      within(section).getByRole("heading", { name: "rain gauge" }),
    ).toBeVisible();
    expect(within(section).getByText("搜索来源：source-key")).toBeVisible();
    expect(
      within(section).getByText(/请求条件：google · US · en · desktop/),
    ).toBeVisible();
    expect(within(section).getByText(/结果接收时间：/)).toHaveTextContent(
      "供应方观测时间不可用",
    );
    expect(
      within(section).queryByText(/供应方观测时间：/),
    ).not.toBeInTheDocument();
    expect(
      within(section).getByText("仅有部分结果，不能据此判断目标未出现。"),
    ).toBeVisible();
    expect(
      within(section).getByText("自然排名未确认", { exact: false }),
    ).toBeVisible();
    expect(within(section).getByText(/自然排名 3/)).toBeVisible();
    expect(within(section).getByText(/不计自然排名/)).toBeVisible();
    expect(within(section).getByText("尚不能确认目标是否出现。")).toBeVisible();
    expect(within(section).queryByText(/未找到目标/)).not.toBeInTheDocument();
    expect(
      within(section).getByRole("link", { name: "Organic result" }),
    ).toHaveAttribute("href", "https://example.org/source");
    expect(
      within(section).queryByRole("link", { name: "Ad result" }),
    ).not.toBeInTheDocument();
    expect(
      within(section).getByRole("link", { name: "查看搜索记录" }),
    ).toHaveAttribute(
      "href",
      "/app/tenant/project/measurement?tab=search&searchRecord=search-id",
    );
    expect(
      within(section).getByText(/"protocol_version": "search-v1"/),
    ).not.toBeVisible();
    await userEvent.click(within(section).getByText("搜索条件与证据详情"));
    expect(
      within(section).getByText(/"protocol_version": "search-v1"/),
    ).toBeVisible();
    expect(save).not.toHaveBeenCalled();
  });
  it("preserves missing evidence without borrowing live task state or inventing ranks", async () => {
    setup({
      ...preview,
      search: {
        ...searchFixture,
        coverage: { planned: 1, counts: { no_eligible_observation: 1 } },
        samples: [{ ...searchFixture.samples[0], evidence: null }],
      },
    });
    const section = await screen.findByRole("region", { name: "传统搜索" });
    expect(
      within(section).getByText("截至报告时间暂无可用搜索证据", {
        exact: true,
      }),
    ).toBeVisible();
    expect(
      within(section).queryByText(/结果接收时间|供应方观测时间|自然排名/),
    ).not.toBeInTheDocument();
    expect(within(section).queryByText("已完成")).not.toBeInTheDocument();
  });
  it("localizes provider-time evidence without mixing it with receipt time", async () => {
    await i18n.changeLanguage("en");
    const sample = searchFixture.samples[0];
    setup({
      ...preview,
      search: {
        ...searchFixture,
        samples: [
          {
            ...sample,
            evidence: {
              ...sample.evidence!,
              evidence_time_basis: "provider_observed_at",
              evidence_time: "2026-10-02T00:00:00Z",
              observation: {
                ...sample.evidence!.observation,
                provider_observed_at: "2026-10-02T00:00:00Z",
              },
            },
          },
        ],
      },
    });
    const section = await screen.findByRole("region", {
      name: "Traditional search",
    });
    expect(
      within(section).getByText(/Provider observation time:/),
    ).toBeVisible();
    expect(
      within(section).queryByText(/Result received:/),
    ).not.toBeInTheDocument();
    expect(within(section).getByText(/Organic rank 3/)).toBeVisible();
  });
  it("shows a read-only preview with separate original outcome and saved analysis without a cycle", async () => {
    const { save, detail } = setup();
    expect(await screen.findByText("原测量结果：结果未知")).toBeInTheDocument();
    expect(screen.getByText("Saved response answer")).toBeInTheDocument();
    expect(screen.getByText("analysis-model")).toBeInTheDocument();
    expect(screen.getByText("analysis-revision")).toBeInTheDocument();
    const questionHeadings = screen
      .getAllByRole("heading", {
        name: "Which lamp suits camping?",
      })
      .filter((heading) => heading.closest(".measurement-result-question"));
    expect(questionHeadings.length).toBeGreaterThan(0);
    for (const heading of questionHeadings) {
      expect(heading).toBeVisible();
      expect(heading.closest("summary")).not.toBeNull();
    }
    expect(
      screen.queryByRole("heading", {
        name: preview.samples[0].comparison_key,
      }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByText(preview.samples[0].comparison_key),
    ).not.toBeVisible();
    expect(screen.getByText("analysis-revision")).not.toBeVisible();
    expect(screen.getByText("digest")).not.toBeVisible();
    expect(screen.getByText("Saved response answer")).not.toBeVisible();
    await userEvent.click(screen.getByText("完整回答与引用"));
    expect(screen.getByText("Saved response answer")).toBeVisible();
    expect(screen.getByText(/报告范围：/)).toHaveTextContent("UTC");
    await userEvent.click(screen.getByText("记录详情"));
    expect(screen.getByText("analysis-revision")).toBeVisible();
    expect(screen.getByText("digest")).toBeVisible();
    expect(screen.getByText(preview.samples[0].comparison_key)).toBeVisible();
    expect(screen.getByText(/已核验联网回答 0 项/)).toHaveTextContent(
      "已存原文分析 1 项（单独统计）",
    );
    expect(
      screen.getByRole("link", { name: "https://example.org/evidence" }),
    ).toHaveAttribute("href", "https://example.org/evidence");
    expect(
      screen.queryByRole("link", { name: "javascript:alert(1)" }),
    ).not.toBeInTheDocument();
    expect(save).not.toHaveBeenCalled();
    expect(detail).not.toHaveBeenCalled();
  });
  it("saves only on request and reads the immutable saved correction", async () => {
    const { save, detail } = setup();
    await userEvent.click(
      await screen.findByRole("button", { name: "保存此范围的报告" }),
    );
    await waitFor(() =>
      expect(save).toHaveBeenCalledWith("tenant", "project", preview),
    );
    expect(await screen.findByText("报告版本 2")).toBeInTheDocument();
    expect(screen.getByText("更正自报告 older-report")).toBeInTheDocument();
    expect(detail).toHaveBeenCalledWith("tenant", "project", "report");
    expect(
      screen.queryByRole("button", { name: "保存此范围的报告" }),
    ).not.toBeInTheDocument();
  });
  it("retains the attempted window after save uncertainty and a preview refresh", async () => {
    const { save, load } = setup();
    save.mockRejectedValueOnce(new Error("private upstream message"));
    await userEvent.click(
      await screen.findByRole("button", { name: "保存此范围的报告" }),
    );
    expect(await screen.findByText(/保存尚未确认/)).toBeInTheDocument();
    load.mockResolvedValue({
      ...preview,
      report_window_end_at: "2026-10-09T00:00:00Z",
    });
    await userEvent.click(screen.getByRole("button", { name: "刷新测量报告" }));
    await waitFor(() => expect(load).toHaveBeenCalledTimes(2));
    await userEvent.click(
      screen.getByRole("button", { name: "保存此范围的报告" }),
    );
    await waitFor(() => expect(save).toHaveBeenCalledTimes(2));
    expect(save.mock.calls[0]).toEqual(save.mock.calls[1]);
    expect(
      screen.queryByText("private upstream message"),
    ).not.toBeInTheDocument();
  });
  it("localizes the preview without hiding unknown outcomes", async () => {
    await i18n.changeLanguage("en");
    setup();
    expect(
      await screen.findByText("Original measurement: Unknown"),
    ).toBeInTheDocument();
    expect(screen.getByText("Last seven days · preview")).toBeInTheDocument();
  });
});

const searchFixture: api.MeasurementPeriodSearchSection = {
  schema_version: "v1",
  coverage: { planned: 1, counts: { partial: 1 } },
  samples: [
    {
      cohort: {
        measurement_id: "search-id",
        source_key: "source-key",
        query: "rain gauge",
        protocol: {
          query: "rain gauge",
          engine: "google",
          source: "search-source",
          surface: "third_party_api",
          country: "US",
          city: null,
          language: "en",
          device: "desktop",
          requested_depth: 10,
          protocol_version: "search-v1",
        },
        target: {
          kind: "host",
          host: "target.example.org",
          include_subdomains: true,
        },
        target_rule_version: "v1",
        question_binding: null,
        scheduled_at: "2026-10-02T00:00:00Z",
        created_at: "2026-10-01T00:00:00Z",
        stored_at: "2026-10-01T00:00:01Z",
      },
      evidence: {
        raw_stored_at: "2026-10-02T00:01:01Z",
        observation_stored_at: "2026-10-02T00:02:01Z",
        evidence_time: "2026-10-02T00:01:00Z",
        evidence_time_basis: "received_at",
        target_match: { status: "undetermined" },
        observation: {
          observation_id: "observation",
          measurement_id: "search-id",
          attempt_id: "attempt",
          raw_evidence_id: "evidence",
          raw_sha256: "hash",
          parser_version: "parser",
          provider_observed_at: null,
          received_at: "2026-10-02T00:01:00Z",
          analyzed_at: "2026-10-02T00:02:00Z",
          status: "partial",
          actual_conditions: {},
          coverage: {
            requested_depth: 10,
            observed_organic_depth: 3,
            pages_received: 1,
            completion: "partial",
            truncated: true,
          },
          source_limitations: ["requested_conditions_unverified"],
          results: [
            {
              kind: "organic",
              raw_kind: "organic",
              raw_url: "https://example.org/source",
              normalized_url: "https://example.org/source",
              host: "example.org",
              title: "Organic result",
              page: 1,
              position: 4,
              organic_rank: 3,
              absolute_position: 4,
              locator: "/items/0",
            },
            {
              kind: "advertisement",
              raw_kind: "paid",
              raw_url: "javascript:alert(1)",
              normalized_url: null,
              host: null,
              title: "Ad result",
              page: 1,
              position: 1,
              organic_rank: null,
              absolute_position: 1,
              locator: "/items/1",
            },
            {
              kind: "organic",
              raw_kind: "organic",
              raw_url: null,
              normalized_url: null,
              host: null,
              title: "Unranked",
              page: 1,
              position: 5,
              organic_rank: null,
              absolute_position: 5,
              locator: "/items/2",
            },
          ],
        },
      },
    },
  ],
};

describe("platform comparison report integration", () => {
  it.each([false, true])(
    "uses the displayed preview or saved evidence without creating measurements (saved=%s)",
    async (alreadySaved) => {
      focus.name = "Example lamp";
      const recommendation = {
        version: "geo.recommendations.v2",
        status: "verified",
        items: [
          {
            name: focus.name,
            kind: "product",
            mention_order: 1,
            rank: 1,
            reason: "Portable",
            evidence_quote: "Portable lamp",
            citation_urls: [],
            brand_attribution: null,
          },
        ],
      };
      const input: api.MeasurementPeriodPreview = {
        ...preview,
        samples: [
          {
            ...preview.samples[0],
            recommendations: recommendation,
            observation: {
              ...preview.samples[0].observation!,
              observed_at: "2026-10-11T10:00:00Z",
            },
          },
          {
            ...preview.samples[0],
            plan_id: "other-plan",
            target_id: "other-target",
            attempt_id: "other-attempt",
            observation: null,
            recommendations: undefined,
            conditions: {
              ...preview.samples[0].conditions,
              provider: "provider-b",
            },
          },
        ],
      };
      const result: api.MeasurementPeriodReport = {
        ...saved,
        ...input,
        kind: "measurement_period",
        report_id: "selected-report",
      };
      const { load, list, detail, save } = setup(
        input,
        alreadySaved ? [result] : [],
      );
      detail.mockResolvedValue(result);
      if (alreadySaved) {
        await openReportDetails();
        await userEvent.selectOptions(
          screen.getByRole("combobox", { name: "报告时间" }),
          result.report_id,
        );
        await screen.findByRole("link", { name: "用 AI 分析这份报告" });
      }
      const comparison = within(
        await screen.findByRole("region", { name: "平台推荐对比" }),
      );
      const table = comparison.getByRole("table");
      expect(within(table).getAllByRole("row")).toHaveLength(3);
      for (const summary of within(table).getAllByText("查看 1 次样本"))
        await userEvent.click(summary);
      expect(within(table).getByText("有效 1 次 · 不可用 0 次")).toBeVisible();
      expect(within(table).getByText("有效 0 次 · 不可用 1 次")).toBeVisible();
      expect(within(table).getByText("时间未记录：1 次")).toBeVisible();
      expect(comparison.getByText(/计划采样窗口：/)).toHaveTextContent(
        "含开始、不含结束",
      );
      const actual = new Intl.DateTimeFormat("zh-CN", {
        dateStyle: "medium",
        timeStyle: "short",
        timeZone: "UTC",
      }).format(new Date("2026-10-11T10:00:00Z"));
      expect(within(table).getByText(`${actual} 至 ${actual}`)).toBeVisible();
      const links = within(table).getAllByRole("link");
      expect(links[0]).toHaveAttribute(
        "href",
        "/app/tenant/project/measurement?tab=records&record=plan&target=target&attempt=attempt&analysisRevision=analysis-revision",
      );
      expect(links[1]).toHaveAttribute(
        "href",
        "/app/tenant/project/measurement?tab=records&record=other-plan&target=other-target&attempt=other-attempt",
      );
      expect(save).not.toHaveBeenCalled();
      expect(load).toHaveBeenCalledTimes(1);
      expect(list).toHaveBeenCalledTimes(1);
      expect(detail).toHaveBeenCalledTimes(alreadySaved ? 1 : 0);
      expect(
        screen.getByRole("region", { name: "推荐排名变化" }),
      ).not.toBeVisible();
    },
  );
});
