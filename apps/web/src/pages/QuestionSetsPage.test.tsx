import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { FluentProvider, webLightTheme } from "@fluentui/react-components";
import {
  MemoryRouter,
  Route,
  Routes,
  useLocation,
  useNavigate,
} from "react-router-dom";
import { AuthProvider } from "../auth/AuthProvider";
import { setCsrfToken, setUnauthorizedHandler } from "../api/client";
import i18n from "../i18n";
import { QuestionSetsPage } from "./QuestionSetsPage";

async function openSection(name: string, user = userEvent.setup()) {
  if (["问题集", "信源洞察", "传统搜索"].includes(name)) {
    await user.click(screen.getByText("更多", { selector: "summary" }));
    await user.click(screen.getByRole("button", { name }));
  } else {
    await user.click(
      within(screen.getByRole("navigation", { name: "测量页面" })).getByRole(
        "button",
        { name },
      ),
    );
  }
}

const version = {
  id: "version-1",
  question_set_id: "set-1",
  revision: 1,
  parent_version_id: null,
  name: "基础问题",
  questions: [
    {
      id: "revision-1",
      question_id: "question-1",
      text: "怎样选型？",
      intent: "general",
      product_refs: [],
      market: "CN",
      language: "zh-CN",
      source: { kind: "user_provided" },
      weight: 1,
      purpose: "frozen_evaluation",
      split_policy_version: "project_registry_nfkc_v1",
    },
  ],
  optimization_count: 0,
  evaluation_count: 1,
  split_policy_version: "project_registry_nfkc_v1",
  content_hash: "hash-1",
  created_at: "2026-10-01T00:00:00Z",
};
const setSummary = {
  id: "set-1",
  name: "基础问题",
  current_version_id: version.id,
  current_revision: 1,
  question_count: 1,
  optimization_count: 0,
  evaluation_count: 1,
};
const reply = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });

function mockApi({
  existing = false,
  role = "tenant_admin",
  conflict = false,
  listError = false,
  listReady,
  createErrorOnce = false,
  sourceKinds,
}: {
  existing?: boolean;
  role?: string;
  conflict?: boolean;
  listError?: boolean;
  listReady?: Promise<void>;
  createErrorOnce?: boolean;
  sourceKinds?: string[];
} = {}) {
  const calls: {
    path: string;
    method: string;
    body: unknown;
    headers: Headers;
  }[] = [];
  let exists = existing;
  let rejectCreate = createErrorOnce;
  const initialQuestions = sourceKinds
    ? sourceKinds.map((kind, index) => ({
        ...version.questions[0],
        id: `revision-${index + 1}`,
        question_id: `question-${index + 1}`,
        text: `来源问题 ${index + 1}`,
        source: { kind },
        purpose: index === 0 ? "optimization" : "frozen_evaluation",
      }))
    : version.questions;
  let current = {
    ...version,
    questions: initialQuestions,
    optimization_count: sourceKinds ? (sourceKinds.length ? 1 : 0) : 0,
    evaluation_count: sourceKinds
      ? Math.max(sourceKinds.length - 1, 0)
      : version.evaluation_count,
    parent_version_id: null as string | null,
  };
  vi.stubGlobal(
    "fetch",
    vi.fn((request: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(String(request), "http://localhost").pathname;
      const method = init?.method ?? "GET";
      const body = init?.body ? JSON.parse(String(init.body)) : null;
      calls.push({ path, method, body, headers: new Headers(init?.headers) });
      if (path.endsWith("/serp-capabilities"))
        return Promise.resolve(reply([]));
      if (path.endsWith("/serp-measurements"))
        return Promise.resolve(reply({ items: [], next_after: null }));
      if (path.endsWith("/auth/session"))
        return Promise.resolve(
          reply({
            user: {
              id: "user-1",
              login_name: "user@example.test",
              display_name: "User",
            },
            operator: {
              id: "operator-1",
              slug: "operator",
              display_name: "Operator",
            },
            memberships: [
              {
                tenant_id: "tenant-1",
                tenant_slug: "tenant",
                tenant_display_name: "Tenant",
                role,
              },
            ],
            expires_at: "2026-10-01T00:00:00Z",
            csrf_token: "csrf-test",
          }),
        );
      if (path.endsWith("/projects/project-1/question-sets")) {
        if (method === "POST") {
          if (rejectCreate) {
            rejectCreate = false;
            return Promise.resolve(
              reply({ code: "unavailable", message: "Connection lost" }, 503),
            );
          }
          exists = true;
          current = {
            ...version,
            name: body.name,
            questions: body.questions.map(
              (item: (typeof version.questions)[number], index: number) => ({
                ...version.questions[0],
                ...item,
                id: `revision-${index + 1}`,
                question_id: `question-${index + 1}`,
              }),
            ),
          };
          return Promise.resolve(reply(current));
        }
        if (listError)
          return Promise.resolve(
            reply({ code: "internal", message: "Unavailable" }, 503),
          );
        return Promise.resolve(listReady).then(() =>
          reply({
            items: exists
              ? [
                  {
                    ...setSummary,
                    name: current.name,
                    current_revision: current.revision,
                    current_version_id: current.id,
                    question_count: current.questions.length,
                  },
                ]
              : [],
            next_cursor: null,
          }),
        );
      }
      if (path.endsWith("/question-sets/set-1/versions")) {
        if (method === "POST") {
          if (conflict)
            return Promise.resolve(
              reply({ code: "conflict", message: "stale base" }, 409),
            );
          current = {
            ...current,
            id: "version-2",
            revision: 2,
            parent_version_id: "version-1",
            name: body.name,
            questions: body.questions.map(
              (item: (typeof version.questions)[number], index: number) => ({
                ...version.questions[0],
                ...item,
                id: `revision-next-${index + 1}`,
                question_id: item.question_id ?? `question-new-${index + 1}`,
                purpose: index === 0 ? "frozen_evaluation" : "optimization",
              }),
            ),
            optimization_count: 1,
          };
          return Promise.resolve(reply(current));
        }
        return Promise.resolve(
          reply({
            items: [current, version]
              .filter(
                (item, index, array) =>
                  array.findIndex((other) => other.id === item.id) === index,
              )
              .map(
                ({
                  questions: _questions,
                  content_hash: _hash,
                  ...summary
                }) => ({
                  ...summary,
                  question_count: current.questions.length,
                }),
              ),
            next_cursor: null,
          }),
        );
      }
      if (path.endsWith("/question-sets/set-1/versions/version-1"))
        return Promise.resolve(
          reply(current.revision === 1 ? current : version),
        );
      if (path.endsWith("/question-sets/set-1/versions/version-2"))
        return Promise.resolve(reply(current));
      return Promise.resolve(
        reply({ code: "not_found", message: "missing" }, 404),
      );
    }),
  );
  return calls;
}

function NavigationState() {
  const location = useLocation();
  const navigate = useNavigate();
  return (
    <>
      <output data-testid="measurement-url">{location.search}</output>
      <button onClick={() => navigate(-1)}>浏览器返回</button>
    </>
  );
}

function renderPage(initialEntry = "/app/tenant-1/project-1/measurement") {
  return render(
    <QueryClientProvider
      client={
        new QueryClient({
          defaultOptions: {
            queries: { retry: false },
            mutations: { retry: false },
          },
        })
      }
    >
      <FluentProvider theme={webLightTheme}>
        <AuthProvider>
          <MemoryRouter initialEntries={[initialEntry]}>
            <Routes>
              <Route
                path="/app/:tenantId/:projectId/measurement"
                element={
                  <>
                    <QuestionSetsPage />
                    <NavigationState />
                  </>
                }
              />
            </Routes>
          </MemoryRouter>
        </AuthProvider>
      </FluentProvider>
    </QueryClientProvider>,
  );
}

afterEach(async () => {
  sessionStorage.clear();
  vi.unstubAllGlobals();
  setCsrfToken(undefined);
  setUnauthorizedHandler(undefined);
  await i18n.changeLanguage("zh-CN");
});

describe("P13 versioned question sets", () => {
  it("opens a saved rank report without mounting unrelated measurement tabs", async () => {
    const calls = mockApi({ existing: true });
    const baseFetch = globalThis.fetch;
    vi.stubGlobal(
      "fetch",
      vi.fn((request: RequestInfo | URL, init?: RequestInit) => {
        const path = new URL(String(request), "http://localhost").pathname;
        if (path.endsWith("/measurement-plans"))
          return new Promise<Response>(() => {});
        if (path.endsWith("/projects/project-1"))
          return Promise.resolve(
            reply({
              id: "project-1",
              revision: 1,
              settings: {
                competitors: [],
                measurement_targets: [
                  { name: "Example lamp", kind: "product", aliases: [] },
                ],
              },
            }),
          );
        if (path.endsWith("/measurement-reports"))
          return Promise.resolve(reply({ items: [] }));
        if (path.endsWith("/measurement-reports/report-1"))
          return Promise.resolve(
            reply({
              kind: "measurement_period",
              report_id: "report-1",
              project_id: "project-1",
              question_set: {
                question_set_id: "set-1",
                question_set_version_id: "version-1",
              },
              revision: 1,
              correction_of: null,
              report_window_start_at: "2026-09-01T00:00:00Z",
              report_window_end_at: "2026-10-01T00:00:00Z",
              report_timezone: "UTC",
              evidence_as_of: "2026-10-01T00:00:00Z",
              generated_at: "2026-10-01T00:00:00Z",
              input_hash: "hash",
              coverage: {
                planned: 1,
                counts: { unknown: 1 },
                observed_live: 0,
                grounded_saved_analysis: 1,
              },
              samples: [
                {
                  plan_id: "plan-1",
                  target_id: "target-1",
                  attempt_id: "attempt-1",
                  comparison_key: "provider|model|version-1|US|en",
                  conditions: {
                    question: "Which lamp suits camping?",
                    question_set_version: "version-1",
                    provider: "provider",
                    model: "model",
                    surface: "consumer_web",
                    search_mode: "enabled",
                    protocol_version: "v1",
                    market: "US",
                    language: "en",
                    sample_ordinal: 1,
                  },
                  original_status: "unknown",
                  observed_live: false,
                  scheduled_at: "2026-09-01T00:00:00Z",
                  observation: {
                    raw_answer: "Example lamp is a useful camping choice.",
                    citations: [],
                    observed_at: "2026-09-01T00:00:00Z",
                    received_at: "2026-09-01T00:01:00Z",
                    provenance: {
                      revision_id: "analysis-1",
                      source: { kind: "capture", capture_id: "capture-1" },
                      source_sha256: "digest",
                      observed_at: "2026-09-01T00:00:00Z",
                      analyzed_at: "2026-09-01T00:01:00Z",
                      actual_model: "analysis-model",
                      config_revision: 1,
                      parser_version: "v1",
                      prompt_version: "v1",
                    },
                  },
                  recommendations: {
                    version: "geo.recommendations.v2",
                    status: "verified",
                    items: [
                      {
                        name: "Example lamp",
                        kind: "product",
                        mention_order: 1,
                        rank: 1,
                        reason: "Portable",
                        evidence_quote:
                          "Example lamp is a useful camping choice.",
                        citation_urls: [],
                        brand_attribution: null,
                      },
                    ],
                  },
                },
              ],
            }),
          );
        return baseFetch(request, init);
      }),
    );
    renderPage(
      "/app/tenant-1/project-1/measurement?tab=records&set=set-1&version=version-1&rankReport=report-1",
    );
    await userEvent.click(await screen.findByText("报告详情"));
    expect(await screen.findByText("报告版本 1")).toBeVisible();
    const report = screen.getByRole("region", { name: "测量报告" });
    expect(report.closest(".fui-AccordionPanel")).toBeNull();
    expect(
      within(report).queryByRole("heading", { name: "问题集排名报告" }),
    ).not.toBeInTheDocument();
    expect(screen.getAllByLabelText("关注对象")).toHaveLength(1);
    expect(
      within(report).getByRole("columnheader", { name: "推荐率" }),
    ).toBeVisible();
    expect(
      within(report).getByRole("columnheader", {
        name: "首位比例（明确排名推荐中）",
      }),
    ).toBeVisible();
    const statistics = within(
      within(report).getByRole("region", { name: "平台推荐对比" }),
    ).getByRole("table");
    expect(within(statistics).getAllByText(/1 \/ 1/)).toHaveLength(2);
    for (const metric of within(statistics).getAllByText(/1 \/ 1/)) {
      expect(metric).toBeVisible();
    }
    expect(screen.getByRole("button", { name: "测量历史" })).toHaveAttribute(
      "aria-expanded",
      "false",
    );
    const focusSettings = screen.getByText("关注对象设置", {
      selector: "summary",
    });
    expect(focusSettings.closest("details")).not.toHaveAttribute("open");
    await userEvent.click(focusSettings);
    expect(focusSettings.closest("details")).toHaveAttribute("open");
    await userEvent.click(focusSettings);
    expect(report).toBeVisible();
    expect(
      vi
        .mocked(fetch)
        .mock.calls.filter(([request]) =>
          new URL(String(request), "http://localhost").pathname.endsWith(
            "/measurement-reports/report-1",
          ),
        ),
    ).toHaveLength(1);
    expect(
      calls.filter((call) =>
        /\/(serp-capabilities|serp-measurements|citation-insights|source-channel-recommendations|measurement-options|versions)(\/|$)/.test(
          call.path,
        ),
      ),
    ).toEqual([]);
    expect(
      document.querySelector('section[aria-label="开始测量"]'),
    ).toBeEmptyDOMElement();
  });

  it.each(["set", "version"])(
    "clears a selected measurement when changing its %s through the question-set tab",
    async (selection) => {
      mockApi({ existing: true });
      const baseFetch = globalThis.fetch;
      vi.stubGlobal(
        "fetch",
        vi.fn((request: RequestInfo | URL, init?: RequestInit) => {
          const path = new URL(String(request), "http://localhost").pathname;
          if (path.endsWith("/measurement-plans/measurement-1"))
            return Promise.resolve(
              reply({
                plan_id: "measurement-1",
                project_id: "project-1",
                title: "原问题集的测量",
                created_at: version.created_at,
                targets: [],
              }),
            );
          if (path.endsWith("/measurement-plans"))
            return Promise.resolve(reply({ items: [], next_after: null }));
          if (path.endsWith("/question-sets"))
            return Promise.resolve(
              reply({
                items: [
                  setSummary,
                  { ...setSummary, id: "set-2", name: "另一组问题" },
                ],
                next_cursor: null,
              }),
            );
          if (path.endsWith("/versions"))
            return Promise.resolve(
              reply({
                items: [version, { ...version, id: "version-2", revision: 2 }],
                next_cursor: null,
              }),
            );
          return baseFetch(request, init);
        }),
      );
      const user = userEvent.setup();
      renderPage(
        "/app/tenant-1/project-1/measurement?tab=records&record=measurement-1&planId=measurement-1&set=set-1&version=version-1&target=target-1&attempt=attempt-1&analysisRevision=analysis-1&rankReport=report-1",
      );
      expect(await screen.findByText("原问题集的测量")).toBeVisible();
      await openSection("问题集", user);
      await user.selectOptions(
        await within(
          screen.getByRole("region", { name: "问题集" }),
        ).findByLabelText(selection === "set" ? "选择问题集" : "选择版本"),
        selection === "set" ? "set-2" : "version-2",
      );
      expect(screen.getByTestId("measurement-url")).not.toHaveTextContent(
        "record=",
      );
      expect(screen.getByTestId("measurement-url")).not.toHaveTextContent(
        "planId=",
      );
      for (const parameter of [
        "target=",
        "attempt=",
        "analysisRevision=",
        "rankReport=",
      ]) {
        expect(screen.getByTestId("measurement-url")).not.toHaveTextContent(
          parameter,
        );
      }
      await openSection("测量记录", user);
      expect(screen.queryByText("原问题集的测量")).not.toBeInTheDocument();
      expect(screen.getByRole("button", { name: "测量历史" })).toHaveAttribute(
        "aria-expanded",
        "true",
      );
    },
  );
  it("keeps the selected question set version in its measurement-records link", async () => {
    mockApi({ existing: true });
    renderPage(
      "/app/tenant-1/project-1/measurement?tab=sets&set=set-1&version=version-1",
    );
    const link = await screen.findByRole("link", {
      name: "查看此问题集的测量记录",
    });
    expect(link).toHaveAttribute(
      "href",
      "/app/tenant-1/project-1/measurement?tab=records&set=set-1&version=version-1",
    );
  });
  it.each([
    ["zh-CN", "传统搜索"],
    ["en", "Web search"],
  ])(
    "opens the read-only search tab deep link in %s without creating a measurement",
    async (language, label) => {
      await i18n.changeLanguage(language);
      const calls = mockApi();
      renderPage("/app/tenant-1/project-1/measurement?tab=search");
      expect(await screen.findByRole("region", { name: label })).toBeVisible();
      const panel = screen.getByRole("region", { name: label });
      expect(
        within(panel).getByRole("heading", {
          name: i18n.t("title", { ns: "serp" }),
        }),
      ).toBeInTheDocument();
      expect(
        await within(panel).findByText(i18n.t("unavailable", { ns: "serp" })),
      ).toBeInTheDocument();
      expect(
        calls
          .filter((call) => call.path.includes("/serp-"))
          .every((call) => call.method === "GET"),
      ).toBe(true);
    },
  );

  it("keeps search input across tabs and navigates with the existing browser history", async () => {
    mockApi();
    renderPage();
    const user = userEvent.setup();
    await openSection("传统搜索", user);
    expect(screen.getByTestId("measurement-url")).toHaveTextContent(
      "tab=search",
    );
    const panel = screen.getByRole("region", { name: "传统搜索" });
    await user.type(
      within(panel).getByRole("textbox", { name: /关键词/ }),
      "generic topic",
    );
    await openSection("问题集", user);
    await user.click(screen.getByRole("button", { name: "浏览器返回" }));
    expect(screen.getByRole("region", { name: "传统搜索" })).toBeVisible();
    expect(
      within(screen.getByRole("region", { name: "传统搜索" })).getByRole(
        "textbox",
        { name: /关键词/ },
      ),
    ).toHaveValue("generic topic");
  });

  it("creates a named question set from pasted lines and edits it into a second version", async () => {
    const calls = mockApi();
    const user = userEvent.setup();
    renderPage("/app/tenant-1/project-1/measurement?tab=sets");
    expect(await screen.findByText("尚无问题集")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "新建问题集" }));
    await user.type(screen.getByLabelText("问题集名称"), "基础问题");
    await user.type(
      screen.getByLabelText("每行一个问题"),
      "怎样选型？{enter}如何维护？",
    );
    await user.click(screen.getByRole("button", { name: "创建并保存问题集" }));
    expect(await screen.findByText(/评估问题 1/)).toBeInTheDocument();
    const creation = calls.find(
      (call) =>
        call.method === "POST" &&
        call.path.endsWith("/projects/project-1/question-sets"),
    );
    expect(creation?.body).toMatchObject({
      name: "基础问题",
      questions: [
        {
          text: "怎样选型？",
          source: { kind: "user_provided" },
          product_refs: [],
          weight: 1,
        },
        {
          text: "如何维护？",
          source: { kind: "user_provided" },
          product_refs: [],
          weight: 1,
        },
      ],
    });
    expect(creation?.headers.get("Idempotency-Key")).toBe(
      (creation?.body as { idempotency_key: string }).idempotency_key,
    );
    await user.click(
      await screen.findByRole("button", { name: "基于当前版本修订" }),
    );
    await user.click(screen.getByRole("button", { name: "添加问题" }));
    await user.type(screen.getByLabelText("问题 3"), "有哪些规格？");
    await user.click(screen.getByRole("button", { name: "保存为新版本" }));
    expect(
      await screen.findByRole("heading", { name: "基础问题 · v2" }),
    ).toBeInTheDocument();
    const revision = calls.find(
      (call) =>
        call.method === "POST" &&
        call.path.endsWith("/question-sets/set-1/versions"),
    );
    expect(revision?.body).toMatchObject({
      base_version_id: "version-1",
      questions: [
        { question_id: "question-1", text: "怎样选型？" },
        { question_id: "question-2", text: "如何维护？" },
        { text: "有哪些规格？" },
      ],
    });
  });

  it("creates, reviews and revises a set in English without translating saved intent", async () => {
    await i18n.changeLanguage("en");
    const calls = mockApi();
    const user = userEvent.setup();
    renderPage("/app/tenant-1/project-1/measurement?tab=sets");
    const sets = within(
      await screen.findByRole("region", { name: "Question sets" }),
    );
    await sets.findByText("No question sets yet");
    await user.click(sets.getByRole("button", { name: "New question set" }));
    await user.type(sets.getByLabelText("Question set name"), "Lanterns");
    await user.type(
      sets.getByLabelText("One question per line"),
      "Which lamp?",
    );
    await user.click(sets.getByRole("button", { name: "Create question set" }));
    expect(await sets.findByText(/Intent: General inquiry/)).toBeVisible();
    await user.click(
      await sets.findByRole("button", { name: "Edit current version" }),
    );
    await user.click(sets.getByText("More settings"));
    expect(sets.getByLabelText("Intent for question 1")).toHaveValue("general");
    await user.click(sets.getByRole("button", { name: "Add question" }));
    await user.type(
      sets.getByLabelText("Question 2"),
      "How long does it last?",
    );
    await user.click(sets.getByRole("button", { name: "Save as new version" }));
    expect(
      await sets.findByRole("heading", { name: "Lanterns · v2" }),
    ).toBeVisible();
    expect(
      calls.find(
        ({ method, path }) => method === "POST" && path.endsWith("/versions"),
      )?.body,
    ).toMatchObject({
      questions: [
        { question_id: "question-1", intent: "general", text: "Which lamp?" },
        { text: "How long does it last?" },
      ],
    });
    await user.selectOptions(
      sets.getByLabelText("Select a version"),
      "version-1",
    );
    expect(await sets.findByText(/Viewing a previous version/)).toBeVisible();
  });

  it("keeps the edit draft and optimistic base when another writer changed the version", async () => {
    const calls = mockApi({ existing: true, conflict: true });
    const user = userEvent.setup();
    renderPage();
    await openSection("问题集", user);
    await user.selectOptions(
      await screen.findByLabelText("选择问题集"),
      "set-1",
    );
    await user.click(
      await screen.findByRole("button", { name: "基于当前版本修订" }),
    );
    await user.clear(screen.getByLabelText("问题 1"));
    await user.type(screen.getByLabelText("问题 1"), "保留我的草稿");
    await user.click(screen.getByRole("button", { name: "保存为新版本" }));
    expect(
      await screen.findByText(/修订有冲突，草稿已保留/),
    ).toBeInTheDocument();
    expect(screen.getByLabelText("问题 1")).toHaveValue("保留我的草稿");
    expect(
      (
        calls.find((call) => call.method === "POST")?.body as {
          base_version_id: string;
        }
      ).base_version_id,
    ).toBe("version-1");
  });

  it("keeps per-question details collapsed until requested and saves edited metadata", async () => {
    const calls = mockApi({ existing: true });
    const user = userEvent.setup();
    renderPage("/app/tenant-1/project-1/measurement?tab=sets&set=set-1");
    await screen.findByRole("heading", { name: "基础问题 · v1" });
    expect(
      screen.queryByText(/project_registry_nfkc_v1/),
    ).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "基于当前版本修订" }));
    const questionRow = screen
      .getByLabelText("问题 1")
      .closest(".question-sets-edit-row") as HTMLElement;
    const details = within(questionRow)
      .getByText("更多设置")
      .closest("details") as HTMLDetailsElement;
    expect(details).not.toHaveAttribute("open");
    expect(
      within(details).getByRole("textbox", { name: "问题 1 意图" }),
    ).toHaveValue("general");
    await user.click(within(questionRow).getByText("更多设置"));
    await user.clear(screen.getByRole("textbox", { name: "问题 1 意图" }));
    await user.type(
      screen.getByRole("textbox", { name: "问题 1 意图" }),
      "compare",
    );
    await user.click(within(questionRow).getByText("更多设置"));
    expect(details).not.toHaveAttribute("open");
    await user.click(screen.getByRole("button", { name: "保存为新版本" }));
    await screen.findByRole("heading", { name: "基础问题 · v2" });
    expect(screen.getByText(/意图 对比/)).toBeVisible();
    const revision = calls.find(
      ({ method, path }) =>
        method === "POST" && path.endsWith("/question-sets/set-1/versions"),
    );
    expect(revision?.body).toMatchObject({
      questions: [
        {
          text: "怎样选型？",
          intent: "compare",
          market: "CN",
          language: "zh-CN",
          weight: 1,
        },
      ],
    });
  });

  it("supports a read-only project and recoverable list failure", async () => {
    mockApi({ existing: true, role: "viewer" });
    renderPage();
    await openSection("问题集");
    expect(await screen.findByText(/当前角色为只读/)).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "创建并保存问题集" }),
    ).not.toBeInTheDocument();
    const user = userEvent.setup();
    await user.selectOptions(
      await screen.findByLabelText("选择问题集"),
      "set-1",
    );
    expect(await screen.findByText(/全部用于独立评估/)).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "基于当前版本修订" }),
    ).not.toBeInTheDocument();
  });

  it("shows a retriable error when list access fails", async () => {
    const calls = mockApi({ listError: true });
    renderPage();
    await openSection("问题集");
    expect(await screen.findByText("问题集无法读取")).toBeInTheDocument();
    expect(
      within(
        screen.getByText("问题集无法读取").closest(".fui-MessageBar")!,
      ).getByRole("button", { name: /重试/ }),
    ).toBeInTheDocument();
    expect(
      calls.filter(
        (item) => item.path.endsWith("/question-sets") && item.method === "GET",
      ),
    ).toHaveLength(1);
  });

  it("opens a version deep link, follows browser history, and keeps an unsaved revision across tabs and version browsing", async () => {
    mockApi({ existing: true });
    const user = userEvent.setup();
    renderPage(
      "/app/tenant-1/project-1/measurement?tab=sets&set=set-1&version=version-1",
    );
    await screen.findByRole("heading", { name: "基础问题 · v1" });
    await user.click(
      await screen.findByRole("button", { name: "基于当前版本修订" }),
    );
    await user.clear(screen.getByLabelText("问题 1"));
    await user.type(screen.getByLabelText("问题 1"), "未保存的修订");
    await openSection("信源洞察", user);
    expect(screen.getByTestId("measurement-url")).toHaveTextContent(
      "tab=insights",
    );
    await user.click(screen.getByRole("button", { name: "浏览器返回" }));
    expect(screen.getByLabelText("问题 1")).toHaveValue("未保存的修订");
    await openSection("开始测量", user);
    await openSection("问题集", user);
    expect(screen.getByLabelText("问题 1")).toHaveValue("未保存的修订");
    expect(screen.getByTestId("measurement-url")).toHaveTextContent(
      "set=set-1",
    );
  });

  it("waits for the set list after version detail loads before editing and preserves the revision draft", async () => {
    let releaseList!: () => void;
    const listReady = new Promise<void>((resolve) => {
      releaseList = resolve;
    });
    const calls = mockApi({ existing: true, listReady });
    const user = userEvent.setup();
    renderPage(
      "/app/tenant-1/project-1/measurement?tab=sets&set=set-1&version=version-1",
    );

    expect(
      await screen.findByRole("heading", { name: "基础问题 · v1" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "基于当前版本修订" }),
    ).not.toBeInTheDocument();
    expect(
      calls.filter(
        ({ path, method }) =>
          method === "GET" &&
          path.endsWith("/projects/project-1/question-sets"),
      ),
    ).toHaveLength(1);

    releaseList();
    await user.click(
      await screen.findByRole("button", { name: "基于当前版本修订" }),
    );
    expect(screen.getByLabelText("问题 1")).toHaveValue("怎样选型？");
    await user.clear(screen.getByLabelText("问题 1"));
    await user.type(screen.getByLabelText("问题 1"), "延迟加载后保留的修订");
    await openSection("信源洞察", user);
    await user.click(screen.getByRole("button", { name: "浏览器返回" }));
    expect(screen.getByLabelText("问题 1")).toHaveValue("延迟加载后保留的修订");
    expect(screen.getByTestId("measurement-url")).toHaveTextContent(
      "version=version-1",
    );
    expect(calls.filter(({ method }) => method === "POST")).toHaveLength(0);

    await user.click(screen.getByRole("button", { name: "保存为新版本" }));
    await screen.findByRole("heading", { name: "基础问题 · v2" });
    const revisions = calls.filter(
      ({ path, method }) =>
        method === "POST" && path.endsWith("/question-sets/set-1/versions"),
    );
    expect(revisions).toHaveLength(1);
    expect(revisions[0].body).toMatchObject({
      base_version_id: "version-1",
      questions: [{ question_id: "question-1", text: "延迟加载后保留的修订" }],
    });
  });

  it("holds a new-set draft when tabs switch and opens creation only on request", async () => {
    mockApi();
    const user = userEvent.setup();
    renderPage();
    expect(screen.queryByLabelText("问题集名称")).not.toBeInTheDocument();
    await openSection("问题集", user);
    await user.click(screen.getByRole("button", { name: "新建问题集" }));
    await user.type(screen.getByLabelText("问题集名称"), "未保存的问题集");
    await user.click(screen.getByRole("button", { name: "收起新建" }));
    await user.click(screen.getByRole("button", { name: "新建问题集" }));
    expect(screen.getByLabelText("问题集名称")).toHaveValue("未保存的问题集");
    await openSection("测量记录", user);
    await openSection("问题集", user);
    expect(screen.getByLabelText("问题集名称")).toHaveValue("未保存的问题集");
  });

  it("starts with a question input and keeps measurement records and more actions keyboard-accessible", async () => {
    mockApi();
    const user = userEvent.setup();
    renderPage();
    expect(screen.queryByRole("tablist")).not.toBeInTheDocument();
    expect(
      await screen.findByRole("textbox", { name: "要测量的问题" }),
    ).toBeInTheDocument();
    screen.getByRole("button", { name: "测量记录" }).focus();
    await user.keyboard("{Enter}");
    expect(screen.getByRole("button", { name: "测量记录" })).toHaveAttribute(
      "aria-current",
      "page",
    );
    expect(screen.getByTestId("measurement-url")).toHaveTextContent(
      "tab=records",
    );
    await user.click(screen.getByText("更多", { selector: "summary" }));
    expect(await screen.findByRole("button", { name: "问题集" })).toBeVisible();
    screen.getByRole("button", { name: "问题集" }).focus();
    await user.keyboard("{Enter}");
    expect(screen.getByTestId("measurement-url")).toHaveTextContent("tab=sets");
  });

  it("restores unsaved edits after leaving and returning to the same project page", async () => {
    const calls = mockApi({ existing: true });
    const user = userEvent.setup();
    const page = renderPage(
      "/app/tenant-1/project-1/measurement?tab=sets&set=set-1",
    );
    await screen.findByRole("heading", { name: "基础问题 · v1" });
    await user.click(screen.getByRole("button", { name: "基于当前版本修订" }));
    await user.clear(screen.getByLabelText("问题 1"));
    await user.type(screen.getByLabelText("问题 1"), "返回后继续编辑");
    const stored = JSON.parse(
      sessionStorage.getItem(
        "measurement-drafts:user-1:operator-1:tenant-1:project-1",
      )!,
    ) as { drafts: Record<string, { key: string }> };
    const revisionKey = stored.drafts["set-1"].key;
    page.unmount();
    renderPage("/app/tenant-1/project-1/measurement?tab=sets&set=set-1");
    expect(await screen.findByLabelText("问题 1")).toHaveValue(
      "返回后继续编辑",
    );
    await user.click(screen.getByRole("button", { name: "保存为新版本" }));
    await screen.findByRole("heading", { name: "基础问题 · v2" });
    const revision = calls.find(
      ({ path, method }) =>
        method === "POST" && path.endsWith("/question-sets/set-1/versions"),
    );
    expect(revision?.body).toMatchObject({ idempotency_key: revisionKey });
  });

  it("reuses the same create request after an uncertain response and route return", async () => {
    const calls = mockApi({ createErrorOnce: true });
    const user = userEvent.setup();
    const page = renderPage();
    await openSection("问题集", user);
    await user.click(await screen.findByRole("button", { name: "新建问题集" }));
    await user.type(screen.getByLabelText("问题集名称"), "待确认问题");
    await user.type(screen.getByLabelText("每行一个问题"), "如何选择？");
    await user.click(screen.getByRole("button", { name: "创建并保存问题集" }));
    await screen.findByText("问题集创建失败");
    const attempts = () =>
      calls.filter(
        ({ path, method }) =>
          method === "POST" &&
          path.endsWith("/projects/project-1/question-sets"),
      );
    const first = attempts()[0];
    expect(first).toBeDefined();
    page.unmount();
    renderPage("/app/tenant-1/project-1/measurement?tab=sets");
    expect(await screen.findByLabelText("问题集名称")).toHaveValue(
      "待确认问题",
    );
    expect(screen.getByLabelText("每行一个问题")).toHaveValue("如何选择？");
    await user.click(screen.getByRole("button", { name: "创建并保存问题集" }));
    await screen.findByRole("heading", { name: "待确认问题 · v1" });
    expect(attempts()).toHaveLength(2);
    expect(attempts()[1].body).toEqual(first.body);
    expect(attempts()[1].headers.get("Idempotency-Key")).toBe(
      first.headers.get("Idempotency-Key"),
    );
  });

  it("recovers the saved version when a draft contains invalid subjects", async () => {
    sessionStorage.setItem(
      "measurement-drafts:user-1:operator-1:tenant-1:project-1",
      JSON.stringify({
        drafts: {
          "set-1": {
            baseVersionId: version.id,
            key: crypto.randomUUID(),
            name: version.name,
            questions: [
              { ...version.questions[0], localId: "q", named_entities: [null] },
            ],
          },
        },
      }),
    );
    mockApi({ existing: true });
    renderPage("/app/tenant-1/project-1/measurement?tab=sets&set=set-1");
    expect(
      await screen.findByRole("button", { name: "基于当前版本修订" }),
    ).toBeVisible();
  });

  it("discards malformed stored drafts without breaking measurement or editing", async () => {
    sessionStorage.setItem(
      "measurement-drafts:user-1:operator-1:tenant-1:project-1",
      JSON.stringify({
        name: 12,
        creating: true,
        drafts: { "set-1": { name: "broken", questions: {} } },
      }),
    );
    mockApi({ existing: true });
    const user = userEvent.setup();
    renderPage("/app/tenant-1/project-1/measurement?tab=sets&set=set-1");
    await screen.findByRole("heading", { name: "基础问题 · v1" });
    expect(screen.queryByLabelText("问题集名称")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "新建问题集" }));
    expect(screen.getByLabelText("问题集名称")).toHaveValue("");
    await user.click(screen.getByRole("button", { name: "基于当前版本修订" }));
    expect(screen.getByLabelText("问题 1")).toHaveValue("怎样选型？");
  });

  it("localizes source and purpose labels without leaking source enums", async () => {
    mockApi({
      existing: true,
      sourceKinds: [
        "user_provided",
        "sales_consultation",
        "product",
        "faq",
        "generated",
        "future_internal",
      ],
    });
    renderPage("/app/tenant-1/project-1/measurement?tab=sets&set=set-1");
    expect(
      await screen.findByText(/用户原问/, { selector: "p" }),
    ).toBeInTheDocument();
    expect(screen.getByText(/销售咨询/, { selector: "p" })).toBeInTheDocument();
    expect(screen.getByText(/产品资料/, { selector: "p" })).toBeInTheDocument();
    expect(screen.getByText(/常见问题/, { selector: "p" })).toBeInTheDocument();
    expect(
      screen.getByText(/AI 预测问题/, { selector: "p" }),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/来源未说明/, { selector: "p" }),
    ).toBeInTheDocument();
    expect(screen.getByText("优化问题")).toBeInTheDocument();
    expect(screen.getAllByText("仅用于评估")).toHaveLength(5);
    for (const sourceKind of [
      "user_provided",
      "sales_consultation",
      "product",
      "faq",
      "generated",
      "future_internal",
    ]) {
      expect(screen.queryByText(sourceKind)).not.toBeInTheDocument();
    }
    expect(screen.getByText(/创建于/)).toHaveTextContent("2026");

    await i18n.changeLanguage("en");
    expect(
      await screen.findByText(/User-submitted question/, { selector: "p" }),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Sales consultation/, { selector: "p" }),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Product information/, { selector: "p" }),
    ).toBeInTheDocument();
    expect(screen.getByText(/FAQ/, { selector: "p" })).toBeInTheDocument();
    expect(
      screen.getByText(/AI-suggested question/, { selector: "p" }),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Source not specified/, { selector: "p" }),
    ).toBeInTheDocument();
    expect(screen.getByText("Optimization question")).toBeInTheDocument();
    expect(screen.getAllByText("Evaluation only")).toHaveLength(5);
    for (const sourceKind of [
      "user_provided",
      "sales_consultation",
      "product",
      "faq",
      "generated",
      "future_internal",
    ]) {
      expect(screen.queryByText(sourceKind)).not.toBeInTheDocument();
    }
    expect(screen.getByText(/Created/)).toHaveTextContent("2026");
  });
});
