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
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { FluentProvider, webLightTheme } from "@fluentui/react-components";
import * as jobs from "../api/channelJobs";
import { channelKeys } from "../api/channels";
import * as channels from "../api/citationInsights";
import * as analyses from "../api/observationAnalysis";
import type { MeasurementTarget } from "../api/projects";
import * as questions from "../api/questions";
import type { RecommendationItem } from "../api/recommendations";
import { MeasurementOutcomeSummary } from "./MeasurementOutcomeSummary";
import { matchSourceChannel } from "./SourceChannelStatus";
import i18n from "../i18n";

let role: "member" | "viewer";
vi.mock("../auth/AuthProvider", () => ({
  useAuth: () => ({
    session: {
      user: { id: "user" },
      operator: { id: "operator" },
      memberships: [{ tenant_id: "tenant", role }],
    },
  }),
}));

let focusTargets: MeasurementTarget[] = [];
vi.mock("../api/projects", () => ({
  useProjectQuery: () => ({
    data: { settings: { measurement_targets: focusTargets } },
    isPending: false,
    isError: false,
  }),
}));

const item: RecommendationItem = {
  name: "Sample purifier",
  kind: "product",
  mention_order: 1,
  rank: null,
  reason: "Quiet operation",
  evidence_quote: "Sample purifier is recommended for quiet operation.",
  citation_urls: ["https://example.test/product"],
  brand_attribution: null,
};
const target: jobs.ChannelTarget = {
  target_id: "target",
  input: {
    kind: "measure",
    account_id: "account",
    provider: "Sample AI",
    model: "Sample model",
    surface: "consumer_web",
    search_mode: "web_search",
    protocol_version: "sample-protocol",
    question_set_version: "ad_hoc.v1",
    question: "Which purifier is suitable for a small room?",
    market: "CN",
    language: "zh-CN",
    scheduled_at: "2026-01-01T00:00:00Z",
    sample_ordinal: 1,
  },
};
const attempt: jobs.ChannelAttempt = {
  attempt_id: "attempt",
  target_id: target.target_id,
  claimed_at: "2026-01-01T00:00:00Z",
  received_at: "2026-01-01T00:01:00Z",
  outcome: {
    status: "unknown",
    detail: "extraction_pending",
    occurred_at: "2026-01-01T00:01:00Z",
    raw_answer: null,
    citations: ["https://example.test/stale-receipt"],
    public_url: null,
    screenshot_ref: null,
    connector_version: null,
    runner_evidence: [],
    fixture: false,
  },
};
function analysis(
  items: RecommendationItem[] | null = [item],
  citations = ["https://example.test/this-answer"],
  revisionId = "revision",
  queries?: string[],
): analyses.ObservationAnalysisRevision {
  return {
    request: {
      revision_id: revisionId,
      target_id: "target",
      attempt_id: "attempt",
      source: { kind: "capture", capture_id: "capture" },
      source_sha256: "a".repeat(64),
      observed_at: "2026-01-01T00:01:00Z",
      prompt_version: "sample-prompt",
      parser_version: "sample-parser",
    },
    request_digest: "b".repeat(64),
    state: "completed",
    created_at: "2026-01-01T00:02:00Z",
    started_at: "2026-01-01T00:02:00Z",
    analyzed_at: "2026-01-01T00:03:00Z",
    result: {
      actual_model: "Sample parser",
      candidate_json: null,
      outcome: {
        status: "grounded",
        raw_answer: "The complete original answer.",
        citations,
        audit: {
          search_queries: queries,
          recommendations:
            items === null
              ? null
              : {
                  version: "geo.recommendations.v2",
                  status: "verified",
                  items,
                },
        },
      },
      prompt_tokens: 0,
      completion_tokens: 0,
    },
  };
}

function withMentions(
  mentions: unknown,
  recommendations: RecommendationItem[] | null = [item],
) {
  const revision = analysis(recommendations);
  if (revision.result?.outcome.status === "grounded")
    revision.result.outcome.audit.mentions = mentions;
  return revision;
}
const mentionedItem = {
  name: "Sample purifier",
  kind: "product",
  description_quote: "Sample purifier is quiet but its filters are expensive.",
  stance: "mixed",
  citation_urls: ["https://example.org/product"],
};
const mentions = (
  items: unknown[] = [mentionedItem],
  coverage = "complete",
) => ({ version: "geo.mentions.v1", status: "verified", coverage, items });
const page = (
  items: analyses.ObservationAnalysisRevision[],
): analyses.ObservationAnalysisPage => ({
  items,
  next_after: null,
  sources: [],
});
function setup({
  targets = [target],
  attempts = [attempt],
  revisions = [analysis()],
  route = "/",
  onSelectSource,
  inChat = false,
}: {
  targets?: jobs.ChannelTarget[];
  attempts?: jobs.ChannelAttempt[];
  revisions?: analyses.ObservationAnalysisRevision[];
  route?: string;
  inChat?: boolean;
  onSelectSource?: (
    source: import("./MeasurementOutcomeSummary").SourceSelection,
  ) => void;
} = {}) {
  const getTarget = vi
    .spyOn(jobs, "getChannelTarget")
    .mockImplementation(async (_tenant, _project, id) => ({
      target: targets.find((entry) => entry.target_id === id)!,
      attempts: attempts.map((entry) => ({ ...entry, target_id: id })),
    }));
  const list = vi
    .spyOn(analyses, "listObservationAnalyses")
    .mockResolvedValue(page(revisions));
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const plan: jobs.StandaloneMeasurementPlan = {
    plan_id: "11111111-1111-4111-8111-111111111111",
    project_id: "project",
    title: "Sample measurement",
    created_at: "2026-01-01T00:00:00Z",
    targets,
  };
  render(
    <FluentProvider theme={webLightTheme}>
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={[route]}>
          <MeasurementOutcomeSummary
            tenantId="tenant"
            projectId="project"
            plan={plan}
            onSelectSource={onSelectSource}
            discussionAction={inChat ? <button>Discuss</button> : undefined}
          />
        </MemoryRouter>
      </QueryClientProvider>
    </FluentProvider>,
  );
  return { getTarget, list, client, plan };
}

beforeEach(async () => {
  role = "member";
  focusTargets = [];
  vi.spyOn(channels, "getSourceChannels").mockResolvedValue([]);
  vi.spyOn(questions, "getQuestionSetVersion").mockRejectedValue(
    new Error("Unavailable"),
  );
  await i18n.changeLanguage("zh-CN");
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it("matches only the exact channel host and path, preserving its relationship", () => {
  const rule: channels.SourceChannel = {
    host: "guide.example.test",
    path_prefix: "/posts/",
    host_relationship: "first_party_post",
    platform_id: "guide",
    publication: {
      connector_availability: "unavailable",
      account_ready: false,
      reason: null,
    },
  };
  const match = (url: string) => matchSourceChannel(url, [rule]);
  expect(match("https://guide.example.test/posts/1")).toBe(rule);
  expect(match("https://sub.guide.example.test/posts/1")).toBeUndefined();
  expect(match("https://guide.example.test/?p=/posts/1")).toBeUndefined();
});

it("keeps priority actions visible above the full evidence in chat", async () => {
  const url = item.citation_urls[0];
  setup({
    inChat: true,
    revisions: [analysis([item], [url], "chat", ["quiet purifiers"])],
  });
  const toggle = await screen.findByText(
    i18n.t("measurementOutcome:allCitations"),
  );
  const disclosure = toggle.closest("details");
  expect(disclosure).not.toHaveAttribute("open");
  expect(screen.getByText("AI 实际检索词：quiet purifiers")).toBeVisible();
  expect(questions.getQuestionSetVersion).not.toHaveBeenCalled();
  expect(screen.getByRole("button", { name: /example\.test/ })).toBeVisible();
  expect(screen.getByText(url)).not.toBeVisible();
  fireEvent.click(toggle);
  expect(disclosure).toHaveAttribute("open");
  expect(screen.getByText(url)).toBeVisible();
});

it("shows the source list immediately when a chat answer has only citations", async () => {
  setup({ inChat: true, revisions: [analysis(null)] });
  expect(
    await screen.findByText("https://example.test/this-answer"),
  ).toBeVisible();
  expect(
    screen.queryByText(i18n.t("measurementOutcome:allCitations")),
  ).toBeNull();
});

describe("same-measurement outcome summary", () => {
  it.each([
    { bound: false, action: "按原题复测", link: "查看复测记录" },
    { bound: true, action: "Retest this question", link: "Open retest record" },
  ])(
    "retests only the second answer once via $action",
    async ({ bound, action, link }) => {
      if (bound) await i18n.changeLanguage("en");
      const reference = {
        question_set_id: "set",
        question_set_version_id: "original-version",
        question_id: "question",
        question_revision_id: "original-revision",
      };
      const common = {
        account_id: "second-account",
        provider: "Second AI",
        model: "second-model",
        surface: "consumer_web",
        search_mode: "web_search",
        protocol_version: "sample-protocol",
        sample_ordinal: 7,
      };
      const question = {
        question: "Which purifier suits a larger room?",
        market: "GB",
        language: "en",
        question_set_version: bound ? "saved-version" : "ad_hoc.v1",
      };
      const second: jobs.ChannelTarget = {
        target_id: "second",
        input: {
          kind: "measure",
          ...common,
          ...question,
          scheduled_at: attempt.claimed_at,
          question_binding: bound
            ? { purpose: "optimization", split_policy_version: "v1", reference }
            : undefined,
        },
      };
      const next = { ...second, target_id: "new-target" };
      let resolveOptions!: (value: jobs.MeasurementOptions) => void;
      const options = vi.spyOn(jobs, "getMeasurementOptions").mockReturnValue(
        new Promise<jobs.MeasurementOptions>((resolve) => {
          resolveOptions = resolve;
        }),
      );
      const ask = vi.fn();
      const previous = "https://example.test/previous?size=large";
      const current = item.citation_urls[0];
      const shared = "https://example.test/shared";
      const { getTarget, list, plan } = setup({
        targets: [target, second],
        revisions: [
          analysis([item], [previous, shared, previous, "/relative"]),
        ],
        inChat: bound,
        onSelectSource: ask,
      });
      const create = vi.spyOn(jobs, "createMeasurementPlan").mockResolvedValue({
        ...plan,
        plan_id: "new-plan",
        targets: [next],
      });
      const row = within(
        screen.getByRole("region", { name: question.question }),
      );
      const button = await row.findByRole("button", { name: action });
      expect(options).not.toHaveBeenCalled();
      const started = Date.now();
      fireEvent.click(button);
      fireEvent.click(button);
      await waitFor(() =>
        expect(options).toHaveBeenCalledWith(
          "tenant",
          "project",
          common.account_id,
        ),
      );
      expect(create).not.toHaveBeenCalled();
      getTarget.mockResolvedValueOnce({
        target: next,
        attempts: [{ ...attempt, target_id: next.target_id }],
      });
      const revision = analysis(
        [{ ...item, name: "Retest pick" }],
        [current, shared, current, "javascript:alert(1)"],
        "new-revision",
      );
      revision.request.target_id = next.target_id;
      list.mockResolvedValueOnce(page([revision]));
      resolveOptions({
        selected_model: "default",
        models: [
          { id: "default", label: "Default" },
          { id: common.model, label: "Original model" },
        ],
      });
      const record = await screen.findByRole("link", { name: link });
      const url = new URL(record.getAttribute("href")!, "https://example.test");
      expect(url.pathname).toBe("/app/tenant/project/measurement");
      expect(Object.fromEntries(url.searchParams)).toEqual({
        tab: "records",
        record: "new-plan",
        ...(bound
          ? { set: "set", version: "original-version" }
          : { folder: "temporary" }),
      });
      expect(
        await screen.findByRole("article", { name: "Retest pick" }),
      ).toBeVisible();
      const result = within(
        row.getByRole("region", { name: bound ? "Retest result" : "复测结果" }),
      );
      const changes = within(
        result.getByRole("region", {
          name: bound ? "Citation changes" : "引用页变化",
        }),
      );
      expect(
        changes.getByText(bound ? /New this time/ : /本次新增/),
      ).toBeVisible();
      expect(
        changes.getByText(bound ? /Only last time/ : /仅上次引用/),
      ).toBeVisible();
      expect(
        changes.getAllByRole("link").map((a) => a.getAttribute("href")),
      ).toEqual([current, previous]);
      fireEvent.click(
        screen.getByRole("button", {
          name: i18n.t("measurementPlanChat:askAbout", {
            host: "example.test",
          }),
        }),
      );
      expect(ask).toHaveBeenCalledWith({
        host: "example.test",
        reference: {
          plan_id: "new-plan",
          target_id: "new-target",
          revision_id: "new-revision",
          citation_index: 0,
        },
      });
      expect(getTarget).toHaveBeenCalledWith(
        "tenant",
        "project",
        next.target_id,
      );
      expect(options).toHaveBeenCalledOnce();
      expect(create).toHaveBeenCalledOnce();
      const [tenant, project, payload] = create.mock.calls[0];
      expect([tenant, project]).toEqual(["tenant", "project"]);
      expect(payload.idempotency_key).toMatch(/\S/);
      const conditions = { ...common, scheduled_at: expect.any(String) };
      expect(payload.measurements).toEqual(
        bound ? [] : [{ ...conditions, ...question }],
      );
      expect(payload.bound_measurements ?? []).toEqual(
        bound ? [{ ...conditions, question: reference }] : [],
      );
      const [submitted] = [
        ...payload.measurements,
        ...(payload.bound_measurements ?? []),
      ];
      expect(Date.parse(submitted.scheduled_at)).toBeGreaterThanOrEqual(
        started,
      );
      expect(Date.parse(submitted.scheduled_at)).toBeLessThanOrEqual(
        Date.now(),
      );
    },
  );

  it("never substitutes the default model when the original is unavailable", async () => {
    const options = vi.spyOn(jobs, "getMeasurementOptions").mockResolvedValue({
      models: [{ id: "other", label: "Other" }],
      selected_model: "other",
    });
    const create = vi
      .spyOn(jobs, "createMeasurementPlan")
      .mockRejectedValue(new Error("Unexpected retest"));
    setup();
    fireEvent.click(await screen.findByRole("button", { name: "按原题复测" }));
    expect(
      await screen.findByText(
        i18n.t("measurementOutcome:modelUnavailable", {
          model: "Sample model",
        }),
      ),
    ).toBeVisible();
    expect(options).toHaveBeenCalledOnce();
    expect(create).not.toHaveBeenCalled();
  });

  it("reuses the submitted retest after a lost response and leaves the draft intact", async () => {
    const options = vi.spyOn(jobs, "getMeasurementOptions").mockResolvedValue({
      models: [{ id: "Sample model", label: "Sample" }],
      selected_model: null,
    });
    const { client, plan } = setup();
    const draft = [
      "measurement-draft",
      "user",
      "operator",
      "tenant",
      "project",
    ];
    client.setQueryData(draft, { question: "An unrelated draft" });
    const create = vi
      .spyOn(jobs, "createMeasurementPlan")
      .mockRejectedValueOnce(new Error("Lost response"))
      .mockResolvedValueOnce({
        ...plan,
        plan_id: "recovered-plan",
        targets: [{ ...target, target_id: "recovered-target" }],
      });
    const button = await screen.findByRole("button", { name: "按原题复测" });
    fireEvent.click(button);
    expect(await screen.findByRole("alert")).toBeVisible();
    fireEvent.click(button);
    await screen.findByRole("link", { name: "查看复测记录" });
    expect(create).toHaveBeenCalledTimes(2);
    expect(create.mock.calls[0]).toEqual(create.mock.calls[1]);
    expect(options).toHaveBeenCalledOnce();
    expect(client.getQueryData(draft)).toEqual({
      question: "An unrelated draft",
    });
  });

  it.each([
    [
      [{ ...item, rank: 2 }],
      [{ ...item, rank: 1 }],
      "上次推荐第 2 位 → 推荐第 1 位",
    ],
    [[item], [], "上次已推荐 → 未上榜"],
    [[], null, "上次未上榜 → 待确认"],
    [null, [{ ...item, rank: 3 }], "上次待确认 → 推荐第 3 位"],
  ] as const)(
    "compares only explicit ranks: %s, %s",
    async (before, after, expected) => {
      focusTargets = [
        { name: "Tracked", kind: "product", aliases: [item.name] },
      ];
      const { plan, list } = setup({
        revisions: [analysis(before && [...before])],
      });
      vi.spyOn(jobs, "getMeasurementOptions").mockResolvedValue({
        models: [{ id: "Sample model", label: "Sample" }],
        selected_model: null,
      });
      vi.spyOn(jobs, "createMeasurementPlan").mockResolvedValueOnce({
        ...plan,
        plan_id: "second-plan",
        targets: [{ ...target, target_id: "second-target" }],
      });
      const button = await screen.findByRole("button", { name: "按原题复测" });
      list.mockResolvedValueOnce(page([analysis(after && [...after])]));
      fireEvent.click(button);
      const result = await screen.findByRole("region", { name: "复测结果" });
      await waitFor(() => expect(result).toHaveTextContent(expected));
      expect(
        within(result).queryByRole("region", { name: "引用页变化" }),
      ).toBeNull();
      expect(
        screen.getAllByRole("heading", {
          name: "Which purifier is suitable for a small room?",
        }),
      ).toHaveLength(1);
    },
  );

  it("lets viewers read the answer without a retest action", async () => {
    role = "viewer";
    setup();
    expect(
      await screen.findByRole("article", { name: item.name }),
    ).toBeVisible();
    expect(screen.queryByRole("button", { name: "按原题复测" })).toBeNull();
  });

  it("updates queries with the displayed answer and never borrows them from older revisions", async () => {
    await i18n.changeLanguage("en");
    const older = analysis(null, [], "old", ["older query"]);
    const { client, list } = setup({ revisions: [older] });
    expect(
      await screen.findByText("AI search queries used: older query"),
    ).toBeVisible();
    list.mockResolvedValue(page([analysis([item], [], "latest", []), older]));
    await act(() =>
      client.invalidateQueries({ queryKey: ["observation-analyses"] }),
    );
    expect(
      await screen.findByRole("article", { name: item.name }),
    ).toBeVisible();
    expect(screen.queryByText(/AI search queries used/)).toBeNull();
  });

  it.each(["zh-CN", "en"])(
    "keeps mention, stance, recommendation and explicit rank together without inferring semantics (%s)",
    async (language) => {
      await i18n.changeLanguage(language);
      focusTargets = [
        { name: "Our purifier", kind: "product", aliases: [item.name] },
      ];
      setup({ revisions: [withMentions(mentions(), [{ ...item, rank: 2 }])] });
      const focus = await screen.findByRole("region", { name: "Our purifier" });
      const text = (key: string) => i18n.t(key, { ns: "measurementOutcome" });
      for (const key of ["mentioned", "stance_mixed", "recommended"])
        expect(within(focus).getByText(text(key))).toBeVisible();
      expect(
        within(focus).getByText(
          i18n.t("measurementOutcome:ranked", { rank: 2 }),
        ),
      ).toBeVisible();
      expect(
        within(focus).getByText(mentionedItem.description_quote),
      ).toBeVisible();
    },
  );

  it.each(["complete", "partial"])(
    "does not equate a negative-only mention with a recommendation (%s)",
    async (coverage) => {
      focusTargets = [{ name: item.name, kind: "product", aliases: [] }];
      setup({
        revisions: [
          withMentions(
            mentions([{ ...mentionedItem, stance: "negative" }], coverage),
            [],
          ),
        ],
      });
      const focus = await screen.findByRole("region", { name: item.name });
      expect(within(focus).getByText("本次回答已提及")).toBeVisible();
      expect(within(focus).getByText("回答态度：负面")).toBeVisible();
      expect(
        within(focus).getByText(`本次推荐名单中没有“${item.name}”`),
      ).toBeVisible();
      expect(
        within(focus).queryByText("本次回答未提及"),
      ).not.toBeInTheDocument();
    },
  );

  it("shows the first short description immediately and keeps repeated mention evidence expandable", async () => {
    focusTargets = [
      { name: item.name, kind: "product", aliases: ["Sample alias"] },
    ];
    const extra = {
      ...mentionedItem,
      name: "Sample alias",
      description_quote: "Sample alias has an expensive filter.",
    };
    setup({ revisions: [withMentions(mentions([mentionedItem, extra]), [])] });
    const focus = await screen.findByRole("region", { name: item.name });
    expect(
      within(focus).getByText(mentionedItem.description_quote),
    ).toBeVisible();
    expect(
      within(focus).queryByRole("button", { name: "展开完整描述" }),
    ).not.toBeInTheDocument();
    expect(within(focus).getByText(extra.description_quote)).not.toBeVisible();
    fireEvent.click(within(focus).getByText("查看其他 1 条提及"));
    expect(within(focus).getByText(extra.description_quote)).toBeVisible();
  });

  it("expands a layout-truncated description without changing its source text", async () => {
    vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(120);
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(60);
    focusTargets = [{ name: item.name, kind: "product", aliases: [] }];
    setup({ revisions: [withMentions(mentions(), [])] });
    const focus = await screen.findByRole("region", { name: item.name });
    const expand = within(focus).getByRole("button", { name: "展开完整描述" });
    const quote = within(focus).getByText(mentionedItem.description_quote);
    expect(quote).toHaveClass("measurement-mention-preview");
    fireEvent.click(expand);
    expect(quote).not.toHaveClass("measurement-mention-preview");
    expect(quote.textContent).toBe(mentionedItem.description_quote);
    fireEvent.click(within(focus).getByRole("button", { name: "收起描述" }));
    expect(quote).toHaveClass("measurement-mention-preview");
  });

  it.each([
    [mentions([]), "本次回答未提及"],
    [
      mentions([], "partial"),
      "目前只确认了部分提及信息，暂不能确认是否提及此对象。",
    ],
    [undefined, "提及情况尚未确认。"],
    [{ ...mentions([]), status: "unverified" }, "提及情况尚未确认。"],
  ])(
    "keeps missing focus mentions bounded by extraction coverage",
    async (extraction, expected) => {
      focusTargets = [{ name: item.name, kind: "product", aliases: [] }];
      setup({ revisions: [withMentions(extraction, [])] });
      const focus = await screen.findByRole("region", { name: item.name });
      expect(within(focus).getByText(expected as string)).toBeVisible();
      expect(
        within(focus).queryByText(/搜不到|网上不存在/),
      ).not.toBeInTheDocument();
    },
  );

  it("retains mention evidence when recommendations are unavailable and does not inherit a product mention for its brand", async () => {
    focusTargets = [
      { name: item.name, kind: "product", aliases: [] },
      { name: item.name, kind: "brand", aliases: [] },
    ];
    setup({ revisions: [withMentions(mentions(), null)] });
    const focus = await screen.findAllByRole("region", { name: item.name });
    expect(within(focus[0]).getByText("本次回答已提及")).toBeVisible();
    expect(within(focus[0]).getByText("暂无可用的推荐结果。")).toBeVisible();
    expect(within(focus[1]).getByText("本次回答未提及")).toBeVisible();
    expect(
      within(focus[1]).queryByText("本次没有确认的旗下产品推荐。"),
    ).not.toBeInTheDocument();
  });
  it("shows extracted recommendations without claiming a tracked product or inventing a rank", async () => {
    setup();
    expect(
      await screen.findByRole("heading", { name: "AI 推荐了谁" }),
    ).toBeVisible();
    expect(screen.queryByText("AI 是否推荐了关注对象")).not.toBeInTheDocument();
    expect(screen.getByText("未明确排名")).toBeVisible();
    expect(screen.queryByText("推荐第 1 位")).not.toBeInTheDocument();
    expect(screen.getByText("Quiet operation")).toBeVisible();
    fireEvent.click(screen.getByText("查看原文依据"));
    expect(screen.getByText(item.evidence_quote)).toBeVisible();
    expect(screen.getByRole("heading", { name: "本次测量结果" })).toBeVisible();
  });

  it("matches exact kind and aliases, shows real rank, and keeps all alternatives", async () => {
    focusTargets = [
      { name: "Sample product", kind: "product", aliases: [item.name] },
    ];
    setup({
      revisions: [
        analysis([
          { ...item, rank: 2 },
          { ...item, name: "Another purifier", mention_order: 2, rank: 1 },
          {
            ...item,
            name: "Sample purifier",
            kind: "brand",
            mention_order: 3,
            rank: null,
          },
        ]),
      ],
    });
    const focus = await screen.findByRole("region", { name: "Sample product" });
    expect(within(focus).getByText("已推荐")).toBeVisible();
    expect(within(focus).getByText("推荐第 2 位")).toBeVisible();
    const alternatives = screen.getByRole("region", { name: "还推荐了谁" });
    expect(within(alternatives).getAllByRole("article")).toHaveLength(2);
    expect(within(alternatives).getByText("Another purifier")).toBeVisible();
  });

  it("does not count missing analysis or unavailable recommendation extraction as absent", async () => {
    focusTargets = [{ name: "Unmeasured item", kind: "product", aliases: [] }];
    setup({ revisions: [analysis(null)] });
    expect(await screen.findByText("暂无可用的推荐结果。")).toBeVisible();
    expect(screen.queryByText(/本次推荐名单中没有/)).not.toBeInTheDocument();
    expect(screen.queryByText("还推荐了谁")).not.toBeInTheDocument();
  });

  it("keeps failed samples unknown and does not use receipt citations as parsed citations", async () => {
    focusTargets = [{ name: "Unmeasured item", kind: "product", aliases: [] }];
    setup({
      attempts: [
        { ...attempt, outcome: { ...attempt.outcome!, status: "failed" } },
      ],
      revisions: [],
    });
    expect(await screen.findByText("本次未取得有效结果。")).toBeVisible();
    expect(screen.queryByRole("button", { name: "按原题复测" })).toBeNull();
    expect(screen.queryByText(/AI 实际检索词/)).toBeNull();
    expect(screen.queryByText(/本次推荐名单中没有/)).not.toBeInTheDocument();
    expect(
      screen.queryByRole("link", { name: /example\.test/ }),
    ).not.toBeInTheDocument();
  });

  it.each([
    ["refused", "AI 拒绝了本次问题。"],
    ["unknown", "本次结果尚未确认。"],
  ] as const)(
    "preserves the %s result as unknown recommendations",
    async (status, message) => {
      setup({
        attempts: [{ ...attempt, outcome: { ...attempt.outcome!, status } }],
        revisions: [],
      });
      expect(await screen.findByText(message)).toBeVisible();
      expect(screen.queryByText(/本次推荐名单中没有/)).not.toBeInTheDocument();
    },
  );

  it("shows waiting status while an attempt is still being collected", async () => {
    const { list } = setup({
      attempts: [{ ...attempt, outcome: null }],
      revisions: [],
    });
    expect(await screen.findByText("正在采集或解析回答。")).toBeVisible();
    expect(list).not.toHaveBeenCalled();
  });

  it("does not promote a fixture to an actual recommendation result", async () => {
    const { list } = setup({
      attempts: [
        {
          ...attempt,
          outcome: { ...attempt.outcome!, status: "observed", fixture: true },
        },
      ],
    });
    expect(
      await screen.findByText("这是一份测试样本，不作为实际推荐结果。"),
    ).toBeVisible();
    expect(screen.queryByRole("article")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "按原题复测" })).toBeNull();
    expect(list).not.toHaveBeenCalled();
  });

  it("retains an observed answer and its citations without inventing recommendation results", async () => {
    focusTargets = [{ name: item.name, kind: "product", aliases: [] }];
    setup({
      attempts: [
        {
          ...attempt,
          outcome: {
            ...attempt.outcome!,
            status: "observed",
            raw_answer: "A saved answer awaiting recommendation extraction.",
            citations: ["https://example.test/observed"],
          },
        },
      ],
      revisions: [],
    });
    expect(await screen.findByText("暂无可用的推荐结果。")).toBeVisible();
    expect(
      screen.getByRole("link", { name: "https://example.test/observed" }),
    ).toBeVisible();
    expect(screen.queryByText(/本次推荐名单中没有/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByText("查看完整回答"));
    expect(
      screen.getByText("A saved answer awaiting recommendation extraction."),
    ).toBeVisible();
  });

  it("distinguishes verified empty recommendations from unknown and does not manufacture content advice", async () => {
    setup({ revisions: [analysis([], [])] });
    expect(await screen.findByText("这次回答没有明确推荐对象。")).toBeVisible();
    expect(
      screen.getByText("查看回答中的推荐理由，与 AI 讨论内容方向。"),
    ).toBeVisible();
    expect(
      screen.queryByRole("link", { name: /example\.test/ }),
    ).not.toBeInTheDocument();
  });

  it("shows the exact recommended alias and kind even without a mention record", async () => {
    focusTargets = [
      { name: "Our purifier", kind: "product", aliases: [item.name] },
    ];
    setup({ revisions: [analysis()] });
    const focus = await screen.findByRole("region", { name: "Our purifier" });
    expect(within(focus).getByText(`推荐名称：${item.name}`)).toBeVisible();
    expect(
      within(focus).getByText(i18n.t("measurementOutcome:kind_product")),
    ).toBeVisible();
  });

  it("separates a directly recommended brand from its affiliated products", async () => {
    focusTargets = [
      { name: "Sample brand", kind: "brand", aliases: ["Brand alias"] },
    ];
    setup({
      revisions: [
        analysis(
          [
            {
              ...item,
              rank: 1,
              brand_attribution: {
                name: "Brand alias",
                evidence_quote: "Sample purifier belongs to Brand alias.",
              },
            },
          ],
          item.citation_urls,
        ),
      ],
    });
    const focus = await screen.findByRole("region", { name: "Sample brand" });
    expect(
      within(focus).getByText("本次推荐名单中没有“Sample brand”"),
    ).toBeVisible();
    expect(within(focus).getByText("旗下产品推荐")).toBeVisible();
    expect(
      within(focus).getByRole("article", { name: item.name }),
    ).toBeVisible();
    expect(within(focus).queryByText("已推荐")).not.toBeInTheDocument();
    expect(screen.getByText("这次回答没有其他明确推荐对象。")).toBeVisible();
    const priority = screen.getByRole("region", { name: "优先跟进的网站" });
    expect(within(priority).getByText(/核对「Sample brand」/)).toBeVisible();
  });

  it("preserves unknown brand attribution instead of declaring no affiliated products", async () => {
    focusTargets = [{ name: "Sample brand", kind: "brand", aliases: [] }];
    setup();
    expect(await screen.findByText(/部分产品的品牌归属未知/)).toBeVisible();
    expect(
      screen.queryByText("本次没有确认的旗下产品推荐。"),
    ).not.toBeInTheDocument();
  });

  it("uses only safe deduplicated citations from the exact saved analysis", async () => {
    const { list, getTarget } = setup({
      revisions: [
        analysis(
          [item],
          [
            "https://example.test/this-answer",
            "https://example.test/this-answer",
            "javascript:alert(1)",
            "data:text/plain,not-a-source",
          ],
        ),
      ],
    });
    const link = await screen.findByRole("link", {
      name: "https://example.test/this-answer",
    });
    expect(link).toHaveAttribute("href", "https://example.test/this-answer");
    expect(
      within(
        screen.getByRole("region", { name: "本次引用中的内容线索" }),
      ).getAllByRole("link"),
    ).toHaveLength(1);
    expect(
      screen.queryByText("https://example.test/stale-receipt"),
    ).not.toBeInTheDocument();
    expect(getTarget).toHaveBeenCalledWith("tenant", "project", "target");
    expect(list).toHaveBeenCalledWith(
      "tenant",
      "project",
      "target",
      "attempt",
      undefined,
      expect.any(AbortSignal),
    );
  });

  it("keeps separate target conditions and respects an exact target and analysis deep link", async () => {
    if (target.input.kind !== "measure")
      throw new Error("Expected measurement fixture");
    const other: jobs.ChannelTarget = {
      ...target,
      target_id: "other-target",
      input: {
        ...target.input,
        model: "Other model",
        provider: "Other AI",
      },
    };
    const { getTarget } = setup({
      targets: [target, other],
      route:
        "/?target=target&attempt=attempt&analysisRevision=selected-revision",
      revisions: [
        analysis([{ ...item, name: "Newer item" }], [], "new", ["new query"]),
        analysis(
          [item],
          ["https://example.test/selected"],
          "selected-revision",
          ["selected query", "second query"],
        ),
      ],
    });
    expect(
      await screen.findByRole("article", { name: item.name }),
    ).toBeVisible();
    expect(screen.queryByText("Newer item")).not.toBeInTheDocument();
    expect(screen.queryByText(/new query/)).toBeNull();
    expect(
      screen.getByText("AI 实际检索词：selected query · second query"),
    ).toBeVisible();
    expect(screen.queryByText("Other AI")).not.toBeInTheDocument();
    expect(getTarget).toHaveBeenCalledTimes(1);
    expect(screen.getByText("模型：Sample model")).toBeVisible();
    expect(
      screen.getByRole("link", { name: "https://example.test/selected" }),
    ).toHaveAttribute("href", "https://example.test/selected");
  });

  it("renders different measurement conditions separately instead of combining their conclusions", async () => {
    if (target.input.kind !== "measure")
      throw new Error("Expected measurement fixture");
    setup({
      targets: [
        target,
        {
          ...target,
          target_id: "second-target",
          input: {
            ...target.input,
            provider: "Second AI",
            model: "Second model",
          },
        },
      ],
    });
    await waitFor(() =>
      expect(
        screen.getAllByRole("heading", { name: "AI 推荐了谁" }),
      ).toHaveLength(2),
    );
    expect(screen.getByText("Sample AI")).toBeVisible();
    expect(screen.getByText("Second AI")).toBeVisible();
    expect(screen.getByText("模型：Sample model")).toBeVisible();
    expect(screen.getByText("模型：Second model")).toBeVisible();
  });

  it("never substitutes a different revision when the selected revision is missing", async () => {
    setup({
      route: "/?target=target&attempt=attempt&analysisRevision=missing",
    });
    expect(
      await screen.findByText("指定的结果版本暂不可用，请查看下方原始记录。"),
    ).toBeVisible();
    expect(screen.queryByRole("article")).not.toBeInTheDocument();
  });

  it("keeps frozen evaluation answers out of content optimization guidance", async () => {
    if (target.input.kind !== "measure")
      throw new Error("Expected measurement fixture");
    setup({
      targets: [
        {
          ...target,
          input: {
            ...target.input,
            question_binding: {
              purpose: "frozen_evaluation",
              split_policy_version: "sample-split",
              reference: {
                question_id: "question",
                question_revision_id: "question-revision",
                question_set_id: "set",
                question_set_version_id: "version",
              },
            },
          },
        },
      ],
      revisions: [
        analysis(
          [{ ...item, citation_urls: ["https://example.test/this-answer"] }],
          undefined,
          "frozen",
          ["held-out query"],
        ),
      ],
    });
    expect(
      await screen.findByText("独立评估样本，可查看原文与引用。"),
    ).toBeVisible();
    expect(screen.queryByText(/held-out query/)).toBeNull();
    expect(screen.queryByRole("button", { name: "按原题复测" })).toBeNull();
    expect(questions.getQuestionSetVersion).not.toHaveBeenCalled();
    expect(
      screen.queryByRole("heading", { name: "本次引用中的内容线索" }),
    ).not.toBeInTheDocument();
    expect(screen.queryByText("优先跟进的网站")).not.toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: "https://example.test/this-answer" }),
    ).toBeVisible();
    expect(
      within(screen.getByRole("region", { name: "example.test" })).queryByText(
        item.reason!,
      ),
    ).not.toBeInTheDocument();
  });

  it.each(["zh-CN", "en"])(
    "prioritizes the focus mention and the best-supported comparison without mixing in unrelated pages (%s)",
    async (language) => {
      await i18n.changeLanguage(language);
      focusTargets = [
        { name: "Our purifier", kind: "product", aliases: [item.name] },
      ];
      const focusPage = "https://shop.example.test/review";
      const available = {
        connector_availability: "available",
        account_ready: true,
        reason: null,
      };
      vi.mocked(channels.getSourceChannels).mockResolvedValue([
        {
          host: "shop.example.test",
          path_prefix: "/review",
          host_relationship: "first_party_post",
          platform_id: "shop",
          publication: available,
        },
        {
          host: "guide.example.test",
          path_prefix: "/articles",
          host_relationship: "first_party_article",
          platform_id: "guide",
          publication: available,
        },
      ]);
      const other = "https://guide.example.test/reviews";
      const third = "https://news.example.test/news";
      const revision = analysis(
        [
          {
            ...item,
            name: "Alternative A",
            citation_urls: [third, other, other],
          },
          {
            ...item,
            name: "Alternative B",
            mention_order: 2,
            citation_urls: [other],
          },
        ],
        [
          "https://shop.example.test/unrelated",
          third,
          other,
          focusPage,
          focusPage,
        ],
      );
      if (revision.result?.outcome.status === "grounded")
        revision.result.outcome.audit.mentions = mentions([
          {
            ...mentionedItem,
            stance: "negative",
            citation_urls: [focusPage, "https://omitted.example.test/"],
          },
        ]);
      const selectSource = vi.fn();
      setup({ revisions: [revision], onSelectSource: selectSource });
      const shortlist = await screen.findByRole("region", {
        name: i18n.t("measurementOutcome:priorityTitle"),
      });
      expect(
        within(shortlist)
          .getAllByRole("link")
          .map((link) => link.getAttribute("href")),
      ).toEqual([focusPage, other]);
      fireEvent.click(
        within(shortlist).getByRole("button", {
          name: i18n.t("measurementPlanChat:askAbout", {
            host: "shop.example.test",
          }),
        }),
      );
      expect(selectSource).toHaveBeenCalledWith({
        host: "shop.example.test",
        reference: {
          plan_id: "11111111-1111-4111-8111-111111111111",
          target_id: "target",
          revision_id: "revision",
          citation_index: 3,
        },
      });
      expect(within(shortlist).getByText(/Our purifier/)).toBeVisible();
      expect(within(shortlist).getByText(/Alternative A/)).toBeVisible();
      expect(
        await within(shortlist).findByText(
          i18n.t("measurementOutcome:channelConnected"),
        ),
      ).toBeVisible();
      expect(
        within(shortlist).getByText(i18n.t("measurementOutcome:channelManual")),
      ).toBeVisible();
      expect(channels.getSourceChannels).toHaveBeenCalledOnce();
      const source = screen.getByRole("region", { name: "shop.example.test" });
      const linked = within(source)
        .getByRole("link", { name: focusPage })
        .closest("li")!;
      expect(
        within(linked).getByText(mentionedItem.description_quote),
      ).toBeVisible();
      expect(
        within(linked).getByText(i18n.t("measurementOutcome:stance_negative")),
      ).toBeVisible();
      expect(
        within(shortlist).getAllByText(
          i18n.t("measurementOutcome:priorityPages", { count: 1 }),
        ),
      ).toHaveLength(2);
      expect(
        screen.queryByText("omitted.example.test"),
      ).not.toBeInTheDocument();
    },
  );

  it("refreshes channel readiness after account connection without reloading the answer", async () => {
    const rules = (ready: boolean) => [
      {
        host: "example.test",
        path_prefix: null,
        host_relationship: "first_party_story",
        platform_id: "sample",
        publication: {
          connector_availability: "available",
          account_ready: ready,
          reason: null,
        },
      },
    ];
    vi.mocked(channels.getSourceChannels)
      .mockResolvedValueOnce(rules(false))
      .mockResolvedValue(rules(true));
    const { client, list } = setup({
      revisions: [analysis([item], item.citation_urls)],
    });
    expect(await screen.findByText("可接入发布账号")).toBeVisible();
    await act(() =>
      client.invalidateQueries({
        queryKey: channelKeys.accounts("user", "operator", "tenant", "project"),
      }),
    );
    expect(await screen.findByText("发布账号已连接")).toBeVisible();
    expect(channels.getSourceChannels).toHaveBeenCalledTimes(2);
    expect(list).toHaveBeenCalledOnce();
  });

  it("keeps the original source accessible while the channel directory is unavailable", async () => {
    vi.mocked(channels.getSourceChannels).mockRejectedValue(
      new Error("offline"),
    );
    setup({ revisions: [analysis([item], item.citation_urls)] });
    expect(await screen.findByText("渠道状态待确认")).toBeVisible();
    expect(screen.getByRole("link", { name: "example.test" })).toHaveAttribute(
      "href",
      item.citation_urls[0],
    );
  });

  it("localizes summary copy while preserving original answer language", async () => {
    await i18n.changeLanguage("en");
    setup();
    expect(
      await screen.findByRole("heading", { name: "Who did AI recommend?" }),
    ).toBeVisible();
    expect(screen.getByText("Quiet operation")).toBeVisible();
    expect(screen.getByText("No explicit rank")).toBeVisible();
  });

  it("links the selected plan to chat using only its stable business reference", async () => {
    setup();
    const link = screen.getByRole("link", { name: "与 AI 讨论本次测量" });
    expect(link).toHaveAttribute(
      "href",
      "/app/tenant/project/chat?measurementPlan=11111111-1111-4111-8111-111111111111",
    );
    expect(link.getAttribute("href")).not.toContain("question");
  });

  it.each(["zh-CN", "en"])(
    "groups exact cited pages with their extracted recommendation reasons (%s)",
    async (language) => {
      await i18n.changeLanguage(language);
      const cited = "https://example.test/review";
      const otherPage = "https://example.test/other";
      setup({
        revisions: [
          analysis(
            [{ ...item, citation_urls: [cited, cited] }],
            [cited, otherPage, cited],
          ),
        ],
      });
      const source = await screen.findByRole("region", {
        name: "example.test",
      });
      expect(within(source).getAllByRole("link")).toHaveLength(2);
      const linkedPage = within(source)
        .getByRole("link", { name: cited })
        .closest("li")!;
      expect(within(linkedPage).getByText(item.name)).toBeVisible();
      expect(within(linkedPage).getAllByText(item.reason!)).toHaveLength(1);
      expect(
        within(linkedPage).queryByText(item.evidence_quote),
      ).not.toBeVisible();
      fireEvent.click(
        within(linkedPage).getByText(
          i18n.t("evidence", { ns: "measurementOutcome" }),
        ),
      );
      expect(within(linkedPage).getByText(item.evidence_quote)).toBeVisible();
      const unrelatedPage = within(source)
        .getByRole("link", { name: otherPage })
        .closest("li")!;
      expect(
        within(unrelatedPage).getByText(
          i18n.t("citationUnlinked", { ns: "measurementOutcome" }),
        ),
      ).toBeVisible();
      expect(
        within(unrelatedPage).queryByText(item.reason!),
      ).not.toBeInTheDocument();
      expect(
        screen.getByText(
          i18n.t("nextWithSources", { ns: "measurementOutcome" }),
        ),
      ).toBeVisible();
    },
  );

  it("does not promote recommendation-only URLs or unsafe URLs to cited pages", async () => {
    const valid = "https://example.test/recorded";
    const unsafe = [
      "javascript:alert(1)",
      "data:text/plain,not-a-source",
      "https://private:secret@example.test/page",
      "/relative-page",
      "not a URL",
    ];
    setup({
      revisions: [
        analysis(
          [
            {
              ...item,
              citation_urls: ["https://example.test/not-cited", ...unsafe],
            },
          ],
          [valid, ...unsafe],
        ),
      ],
    });
    const source = await screen.findByRole("region", { name: "example.test" });
    expect(within(source).getAllByRole("link")).toHaveLength(1);
    expect(within(source).getByRole("link")).toHaveAttribute("href", valid);
    expect(within(source).queryByText(item.name)).not.toBeInTheDocument();
    expect(
      screen.queryByText("https://example.test/not-cited"),
    ).not.toBeInTheDocument();
    for (const value of unsafe)
      expect(screen.queryByText(value)).not.toBeInTheDocument();
  });

  it("keeps different query strings and fragments separate when linking recommendations", async () => {
    const cited = "https://example.test/article?variant=a#section";
    const other = "https://example.test/article?variant=b#section";
    const fragment = "https://example.test/article?variant=a#other-section";
    setup({
      revisions: [
        analysis(
          [{ ...item, citation_urls: [other, fragment] }],
          [cited, other, fragment],
        ),
      ],
    });
    const source = await screen.findByRole("region", { name: "example.test" });
    const firstPage = within(source)
      .getByRole("link", { name: cited })
      .closest("li")!;
    expect(within(firstPage).queryByText(item.name)).not.toBeInTheDocument();
    const secondPage = within(source)
      .getByRole("link", { name: other })
      .closest("li")!;
    expect(within(secondPage).getByText(item.name)).toBeVisible();
    fireEvent.click(within(source).getByText("展开其余 1 个引用页面"));
    const fragmentPage = within(source)
      .getByRole("link", { name: fragment })
      .closest("li")!;
    expect(within(fragmentPage).getByText(item.name)).toBeVisible();
  });

  it("distinguishes unavailable recommendation associations from verified unlinked citations", async () => {
    setup({ revisions: [analysis(null)] });
    const source = await screen.findByRole("region", { name: "example.test" });
    expect(within(source).getByText("暂无可用的推荐关联信息。")).toBeVisible();
    expect(
      within(source).queryByText("这条引用未关联具体推荐对象。"),
    ).not.toBeInTheDocument();
  });

  it("keeps extra websites, pages and associations behind expandable summaries", async () => {
    const urls = [
      "https://one.example.test/a",
      "https://one.example.test/b",
      "https://one.example.test/c",
      "https://two.example.test/a",
      "https://three.example.test/a",
      "https://four.example.test/a",
    ];
    setup({
      revisions: [
        analysis(
          [1, 2, 3].map((number) => ({
            ...item,
            name: `Product ${number}`,
            mention_order: number,
            citation_urls: [urls[0]],
          })),
          urls,
        ),
      ],
    });
    const clues = await screen.findByRole("region", {
      name: "本次引用中的内容线索",
    });
    expect(within(clues).getAllByRole("link")).toHaveLength(6);
    for (const index of [0, 1, 3, 4])
      expect(
        within(clues).getByRole("link", { name: urls[index] }),
      ).toBeVisible();
    for (const index of [2, 5])
      expect(
        within(clues).getByRole("link", { name: urls[index] }),
      ).not.toBeVisible();
    fireEvent.click(within(clues).getByText("展开其余 1 个引用网站"));
    expect(within(clues).getByRole("link", { name: urls[5] })).toBeVisible();
    fireEvent.click(within(clues).getByText("展开其余 1 个引用页面"));
    expect(within(clues).getByRole("link", { name: urls[2] })).toBeVisible();
    expect(within(clues).getByText("Product 3")).not.toBeVisible();
    fireEvent.click(within(clues).getByText("展开其余 1 项关联推荐"));
    expect(within(clues).getByText("Product 3")).toBeVisible();
  });

  it("uses citation associations only from the explicitly selected analysis revision", async () => {
    const url = "https://example.test/shared-page";
    setup({
      route: "/?target=target&attempt=attempt&analysisRevision=selected",
      revisions: [
        analysis(
          [{ ...item, name: "Newer product", citation_urls: [url] }],
          [url],
          "latest",
        ),
        analysis(
          [{ ...item, name: "Selected product", citation_urls: [url] }],
          [url],
          "selected",
        ),
      ],
    });
    const source = await screen.findByRole("region", { name: "example.test" });
    expect(within(source).getByText("Selected product")).toBeVisible();
    expect(screen.queryByText("Newer product")).not.toBeInTheDocument();
  });

  it("keeps unclassified historical citations inspectable without content-use guidance", async () => {
    if (target.input.kind !== "measure")
      throw new Error("Expected measurement fixture");
    const url = "https://example.test/history";
    setup({
      targets: [
        {
          ...target,
          input: {
            ...target.input,
            question_set_version: "unclassified-history",
          },
        },
      ],
      revisions: [
        analysis([{ ...item, citation_urls: [url] }], [url], "history", [
          "unclassified query",
        ]),
      ],
    });
    const source = await screen.findByRole("region", { name: "example.test" });
    expect(screen.queryByText(/unclassified query/)).toBeNull();
    expect(screen.queryByRole("button", { name: "按原题复测" })).toBeNull();
    expect(questions.getQuestionSetVersion).not.toHaveBeenCalled();
    expect(within(source).getByRole("link", { name: url })).toBeVisible();
    expect(within(source).queryByText(item.reason!)).not.toBeInTheDocument();
    expect(
      screen.queryByRole("heading", { name: "本次引用中的内容线索" }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByText("这份历史样本的用途尚未确认，可查看原文与引用。"),
    ).toBeVisible();
  });

  it("shows content clues for an optimization-bound question", async () => {
    if (target.input.kind !== "measure")
      throw new Error("Expected measurement fixture");
    const url = "https://example.test/optimization";
    setup({
      targets: [
        {
          ...target,
          input: {
            ...target.input,
            question_set_version: "saved-version",
            question_binding: {
              purpose: "optimization",
              split_policy_version: "sample-split",
              reference: {
                question_id: "question",
                question_revision_id: "question-revision",
                question_set_id: "set",
                question_set_version_id: "version",
              },
            },
          },
        },
      ],
      revisions: [
        analysis([{ ...item, citation_urls: [url] }], [url], "bound", [
          "filter lifespan",
        ]),
      ],
    });
    const source = await screen.findByRole("region", { name: "example.test" });
    expect(screen.getByText("AI 实际检索词：filter lifespan")).toBeVisible();
    expect(within(source).getByText(item.name)).toBeVisible();
    expect(within(source).getByText(item.reason!)).toBeVisible();
  });

  it.each([
    { citations: [] },
    { citations: ["javascript:alert(1)", "/relative"] },
  ])(
    "does not invent sources when no usable citation is recorded: %j",
    async ({ citations }) => {
      setup({ revisions: [analysis([item], citations)] });
      expect(
        await screen.findByText("本次回答没有记录可打开的引用来源。"),
      ).toBeVisible();
      expect(
        screen.queryByRole("heading", { name: "本次引用中的内容线索" }),
      ).not.toBeInTheDocument();
      expect(
        screen.queryByRole("link", { name: /example\.test/ }),
      ).not.toBeInTheDocument();
    },
  );

  it("preserves first-citation website order without ranking channels or merging subdomains", async () => {
    const urls = [
      "https://z.example.test/first",
      "https://a.example.test/second",
      "https://z.example.test/third",
      "https://example.test/fourth",
    ];
    setup({ revisions: [analysis([], urls)] });
    const clues = await screen.findByRole("region", {
      name: "本次引用中的内容线索",
    });
    expect(
      within(clues)
        .getAllByRole("heading")
        .map((heading) => heading.textContent),
    ).toEqual([
      "本次引用中的内容线索",
      "z.example.test",
      "a.example.test",
      "example.test",
    ]);
    expect(
      within(clues)
        .getAllByRole("link")
        .map((link) => link.getAttribute("href")),
    ).toEqual([urls[0], urls[2], urls[1], urls[3]]);
    expect(
      within(clues).queryByText(/优先级|排名|权重|份额/),
    ).not.toBeInTheDocument();
  });

  it("keeps saved results visible when a background refresh fails", async () => {
    const { getTarget, client } = setup();
    expect(
      await screen.findByRole("article", { name: item.name }),
    ).toBeVisible();
    getTarget.mockRejectedValue(new Error("Unavailable"));
    await act(() => client.invalidateQueries({ queryKey: ["channel-target"] }));
    expect(
      await screen.findByText("最新状态暂时无法读取，以下保留已有结果。"),
    ).toBeVisible();
    expect(screen.getByRole("article", { name: item.name })).toBeVisible();
    expect(screen.getByRole("button", { name: "重新读取" })).toBeVisible();
  });
});
