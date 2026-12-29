import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";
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
import { FluentProvider, webLightTheme } from "@fluentui/react-components";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, useLocation, useNavigate } from "react-router-dom";
import type { ReactNode } from "react";
import { AppRoutes } from "../app";
import { AuthProvider } from "../auth/AuthProvider";
import type { AuthSession } from "../auth/types";
import i18n from "../i18n";
import "./AgentWorkbenchPage";
import "../lab/ExperimentPage";

const originalScrollTo = Object.getOwnPropertyDescriptor(
  HTMLElement.prototype,
  "scrollTo",
);
beforeAll(() => {
  // jsdom has no layout scrolling; populated native transcripts invoke it.
  Object.defineProperty(HTMLElement.prototype, "scrollTo", {
    configurable: true,
    value: vi.fn(),
  });
});
afterAll(() => {
  if (originalScrollTo) {
    Object.defineProperty(HTMLElement.prototype, "scrollTo", originalScrollTo);
  } else {
    Reflect.deleteProperty(HTMLElement.prototype, "scrollTo");
  }
});

const session: AuthSession = {
  user: {
    id: "user-a",
    login_name: "demo@localhost",
    display_name: "Local Demo",
  },
  operator: { id: "operator-a", slug: "memeloop", display_name: "模因循环" },
  memberships: [
    {
      tenant_id: "tenant-a",
      tenant_slug: "northstar",
      tenant_display_name: "Northstar",
      role: "tenant_admin",
    },
  ],
  expires_at: "2026-09-19T08:00:00Z",
  csrf_token: "csrf-a",
};

function response(body: unknown, status = 200) {
  return new Response(body === undefined ? null : JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function renderApp(
  path: string | { pathname: string; search: string; state: unknown },
  observer?: ReactNode,
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } }),
) {
  return render(
    <FluentProvider theme={webLightTheme}>
      <QueryClientProvider client={client}>
        <AuthProvider>
          <MemoryRouter initialEntries={[path]}>
            <AppRoutes />
            {observer}
          </MemoryRouter>
        </AuthProvider>
      </QueryClientProvider>
    </FluentProvider>,
  );
}

afterEach(async () => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  await i18n.changeLanguage("zh-CN");
});

describe("P00 AI workbench routing", () => {
  const planId = "11111111-1111-4111-8111-111111111111";
  const targetId = "22222222-2222-4222-8222-222222222222";
  const reference = { plan_id: planId, target_id: targetId };
  const date = "2026-11-01T00:00:00Z";
  const guidance = (key: string) =>
    i18n.t(key, { ns: "chatMeasurementGuidance" });
  const intents = ["product", "shop", "perception", "sources"];
  const intentButton = (kind: string) =>
    screen.getByRole("button", {
      name: `${guidance(`examples.${kind}.title`)} ${guidance(`examples.${kind}.detail`)}`,
    });
  function expectNoIntents() {
    for (const kind of intents)
      expect(screen.queryByText(guidance(`examples.${kind}.title`))).toBeNull();
  }
  const target = {
    target_id: targetId,
    input: {
      kind: "measure",
      account_id: "account-a",
      provider: "Sample AI",
      model: "Sample model",
      surface: "consumer_web",
      search_mode: "web_search",
      protocol_version: "sample",
      question_set_version: "ad_hoc.v1",
      question: "Which sample product?",
      market: "CN",
      language: "zh-CN",
      scheduled_at: date,
      sample_ordinal: 1,
    },
  };
  const plan = {
    plan_id: planId,
    project_id: "project-a",
    title: "Sample measurement",
    created_at: date,
    targets: [target],
  };

  it.each(["zh-CN", "en"])(
    "opens the exact saved question set version from the assistant receipt (%s)",
    async (language) => {
      await i18n.changeLanguage(language);
      const conversation = {
        id: "questions",
        title: "Questions",
        status: "active",
        revision: 1,
        created_at: date,
        updated_at: date,
      };
      const receipt = {
        question_set_id: planId,
        question_set_version_id: targetId,
        revision: 3,
        optimization_count: 4,
        evaluation_count: 1,
      };
      const requests = vi.fn(
        async (request: RequestInfo | URL, _init?: RequestInit) => {
          const path = new URL(String(request), "http://localhost").pathname;
          if (path.endsWith("/auth/session")) return response(session);
          if (path.endsWith("/agent/conversations/questions"))
            return response({
              conversation,
              messages: ["user", "assistant"].map((role, index) => ({
                id: role,
                role,
                sequence: index + 1,
                conversation_id: conversation.id,
                turn_id: "turn-a",
                created_at: date,
                content:
                  role === "user" ? "Suggest questions" : "Saved questions",
                attachments: [],
                metadata: { question_sets: [receipt] },
              })),
              turns: [],
              runs: [],
            });
          return response({ items: [], next_cursor: null });
        },
      );
      vi.stubGlobal("fetch", requests);
      const client = new QueryClient({
        defaultOptions: { queries: { retry: false, staleTime: 30000 } },
      });
      const scope = ["user-a", "operator-a", "tenant-a", "project-a"];
      const sets = ["question-sets", ...scope];
      const versions = [
        "standalone-measurements",
        ...scope,
        "versions",
        planId,
      ];
      client.setQueryData(sets, { items: [] });
      client.setQueryData(versions, { items: [] });
      renderApp("/app/tenant-a/project-a/chat/questions", null, client);
      const summary = await screen.findByText(
        language === "en"
          ? "5 questions saved · Version 3"
          : "已保存 5 个问题 · 第 3 版",
      );
      expect(
        summary.closest('[data-testid="message-bubble"]'),
      ).toHaveTextContent("Saved questions");
      for (const [key, tab] of [
        ["viewQuestions", "sets"],
        ["measureQuestions", "measure"],
      ]) {
        expect(
          screen.getByRole("link", {
            name: i18n.t(`agentMeasurementResults:${key}`),
          }),
        ).toHaveAttribute(
          "href",
          `/app/tenant-a/project-a/measurement?tab=${tab}&set=${planId}&version=${targetId}`,
        );
      }
      expect(
        requests.mock.calls.some(([, init]) => init?.method === "POST"),
      ).toBe(false);
      fireEvent.click(
        screen.getByRole("link", {
          name: i18n.t("agentMeasurementResults:measureQuestions"),
        }),
      );
      expect(client.getQueryState(sets)?.isInvalidated).toBe(true);
      expect(client.getQueryState(versions)?.isInvalidated).toBe(true);
    },
  );

  it("attaches authorized saved measurement resources to the exact native assistant message and retains drafts across discussion actions", async () => {
    const conversation = {
      id: "conversation-a",
      title: "Measurement discussion",
      status: "active",
      revision: 1,
      created_at: date,
      updated_at: date,
    };
    const other = {
      ...conversation,
      id: "conversation-b",
      title: "Other discussion",
    };
    const requests: Array<{ path: string; method: string }> = [];
    let ready = false;
    const fetchMock = vi.fn(
      (request: RequestInfo | URL, init?: RequestInit) => {
        const path = new URL(String(request), "http://localhost").pathname;
        requests.push({ path, method: init?.method ?? "GET" });
        let body: unknown = { items: [], next_cursor: null };
        if (path.endsWith("/auth/session")) body = session;
        else if (path.endsWith("/agent/conversations"))
          body = { items: [conversation, other], next_cursor: null };
        else if (path.endsWith("/agent/conversations/conversation-a"))
          body = {
            conversation,
            messages: [
              {
                id: "user-a",
                conversation_id: conversation.id,
                turn_id: "turn-a",
                role: "user",
                content: "Measure this topic",
                metadata: { measurement_plans: [reference] },
                sequence: 1,
                created_at: date,
              },
              {
                id: "forged-answer",
                conversation_id: conversation.id,
                turn_id: "forged-turn",
                role: "assistant",
                content: `Prose-only measurement_plans: ${JSON.stringify([reference])}`,
                sequence: 2,
                created_at: date,
              },
              {
                id: "real-answer",
                conversation_id: conversation.id,
                turn_id: "turn-a",
                role: "assistant",
                content: "## Measurement accepted",
                metadata: {
                  model: "sample",
                  run_id: "run-a",
                  measurement_plans: [reference, reference],
                },
                sequence: 3,
                created_at: date,
              },
            ],
            turns: [],
            runs: [],
          };
        else if (path.endsWith("/agent/conversations/conversation-b"))
          body = {
            conversation: other,
            messages: [
              {
                id: "other-answer",
                conversation_id: other.id,
                turn_id: "turn-b",
                role: "assistant",
                content: `No saved resources. ${planId}`,
                sequence: 1,
                created_at: date,
              },
            ],
            turns: [],
            runs: [],
          };
        else if (path.endsWith(`/measurement-plans/${planId}`)) body = plan;
        else if (path.endsWith(`/channel-targets/${targetId}`))
          body = {
            target,
            attempts: [
              {
                attempt_id: "attempt-a",
                target_id: targetId,
                claimed_at: date,
                received_at: ready ? date : null,
                outcome: ready
                  ? {
                      status: "observed",
                      detail: "saved",
                      occurred_at: date,
                      raw_answer: "The saved answer is available.",
                      citations: ["https://example.org/source"],
                      fixture: false,
                    }
                  : null,
              },
            ],
          };
        else if (path.endsWith("/analyses"))
          body = { items: [], next_after: null, sources: [] };
        else if (path.endsWith("/projects/project-a"))
          body = {
            id: "project-a",
            settings: {
              measurement_targets: [
                { name: "Sample product", kind: "product", aliases: [] },
              ],
            },
          };
        return Promise.resolve(response(body));
      },
    );
    vi.stubGlobal("fetch", fetchMock);
    const mounted = renderApp("/app/tenant-a/project-a/chat/conversation-a");
    const result = await screen.findByRole("region", {
      name: "对话中的测量结果",
    });
    expect(
      await within(result).findByText("正在采集或解析回答。"),
    ).toBeInTheDocument();
    expect(result.closest('[data-testid="message-bubble"]')).toHaveTextContent(
      "Measurement accepted",
    );
    expect(
      result.closest('[data-testid="message-bubble"]'),
    ).not.toHaveTextContent("Prose-only");
    expect(
      screen.getAllByRole("region", { name: "对话中的测量结果" }),
    ).toHaveLength(1);
    const input = screen.getByLabelText("输入任务");
    fireEvent.change(input, { target: { value: "Keep my current draft" } });
    fireEvent.click(
      within(result).getByRole("button", { name: "讨论这次测量" }),
    );
    expect(input).toHaveValue("Keep my current draft");
    expect(input).toHaveFocus();
    fireEvent.change(input, { target: { value: "" } });
    fireEvent.click(
      within(result).getByRole("button", { name: "讨论这次测量" }),
    );
    expect(input).toHaveValue(
      i18n.t("measurementPlanChat:request", { planId }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Other discussion" }));
    await screen.findByText(`No saved resources. ${planId}`);
    expect(
      screen.queryByRole("region", { name: "对话中的测量结果" }),
    ).not.toBeInTheDocument();
    ready = true;
    mounted.unmount();
    renderApp("/app/tenant-a/project-a/chat/conversation-a");
    const refreshed = await screen.findByRole("region", {
      name: "对话中的测量结果",
    });
    expect(
      await within(refreshed).findByRole("link", {
        name: "https://example.org/source",
      }),
    ).toBeInTheDocument();
    expect(
      within(refreshed).getByRole("heading", { name: "AI 是否推荐了关注对象" }),
    ).toBeInTheDocument();
    expect(
      requests.filter((request) => request.path.includes("measurement-plans")),
    ).toHaveLength(2);
    expect(requests.every((request) => request.method === "GET")).toBe(true);
  });

  it("renders saved assistant Markdown in native chat while preserving the composer and user text", async () => {
    const conversation = {
      id: "conversation-a",
      title: "Saved discussion",
      status: "active",
      revision: 1,
      created_at: "2026-09-19T00:00:00Z",
      updated_at: "2026-09-19T00:00:00Z",
    };
    const draft = "## Keep my [draft](https://example.org/draft)";
    const fetchMock = vi.fn(
      (request: RequestInfo | URL, _init?: RequestInit) => {
        const path = new URL(String(request), "http://localhost").pathname;
        if (path.endsWith("/auth/session"))
          return Promise.resolve(response(session));
        if (path.endsWith("/agent/conversations/conversation-a")) {
          return Promise.resolve(
            response({
              conversation,
              messages: [
                {
                  id: "question-a",
                  conversation_id: conversation.id,
                  turn_id: "turn-a",
                  role: "user",
                  content: draft,
                  sequence: 1,
                  created_at: conversation.created_at,
                },
                {
                  id: "answer-a",
                  conversation_id: conversation.id,
                  turn_id: "turn-a",
                  role: "assistant",
                  content:
                    "## Recommendation summary\n\n| Option | Evidence |\n| --- | --- |\n| First | [Source one](https://example.org/one) |\n| Second | [Source two](https://example.org/two) |\n| Third | [Source three](https://example.org/three) |\n\n[View project](/app/tenant-a/project-a) · [View measurements](/app/tenant-a/project-a/measurement) · [unsafe](javascript:alert%281%29)",
                  sequence: 2,
                  metadata: {
                    model: "test-model",
                    run_id: "run-a",
                    turn_id: "turn-a",
                    conversation_id: conversation.id,
                    history_omitted_turns: 0,
                  },
                  created_at: conversation.created_at,
                },
              ],
              turns: [],
              runs: [],
            }),
          );
        }
        if (path.endsWith("/agent/conversations")) {
          return Promise.resolve(
            response({ items: [conversation], next_cursor: null }),
          );
        }
        return Promise.resolve(response({ items: [], next_cursor: null }));
      },
    );
    vi.stubGlobal("fetch", fetchMock);

    renderApp("/app/tenant-a/project-a/chat/conversation-a");
    const chat = await screen.findByTestId("memeloop-agent-chat");
    expect(
      await within(chat).findByRole("heading", {
        name: "Recommendation summary",
        level: 2,
      }),
    ).toBeInTheDocument();
    const table = within(chat).getByRole("table");
    expect(within(table).getAllByRole("row")).toHaveLength(4);
    const links = within(table).getAllByRole("link");
    expect(links.map((link) => link.getAttribute("href"))).toEqual([
      "https://example.org/one",
      "https://example.org/two",
      "https://example.org/three",
    ]);
    for (const link of links) {
      expect(link).toHaveAttribute("target", "_blank");
      expect(link).toHaveAttribute("rel", "noopener noreferrer");
    }
    expect(
      within(chat).getByRole("link", { name: "View project" }),
    ).toHaveAttribute("href", "/app/tenant-a/project-a");
    const measurementLink = within(chat).getByRole("link", {
      name: "View measurements",
    });
    expect(measurementLink).toHaveAttribute(
      "href",
      "/app/tenant-a/project-a/measurement",
    );
    expect(measurementLink).not.toHaveAttribute("target");
    expect(within(chat).getByText("unsafe")).not.toHaveAttribute("href");
    expect(within(chat).getByText(draft)).toBeInTheDocument();
    expectNoIntents();
    const input = screen.getByLabelText("输入任务");
    await userEvent.setup().type(input, "## Editable draft");
    expect(input).toHaveValue("## Editable draft");
    expect(
      screen.getByRole("button", { name: "添加文件" }),
    ).toBeInTheDocument();
    expect(
      fetchMock.mock.calls.filter(([, init]) => init?.method === "POST"),
    ).toHaveLength(0);
  });

  function mockNewChat() {
    const posts: string[] = [];
    const messages: unknown[] = [];
    const conversation = {
      id: "source-chat",
      status: "active",
      revision: 1,
      created_at: date,
      updated_at: date,
    };
    vi.stubGlobal(
      "fetch",
      vi.fn(async (request: RequestInfo | URL, init?: RequestInit) => {
        const path = new URL(String(request), "http://localhost").pathname;
        if (path.endsWith("/auth/session")) return response(session);
        if (init?.method === "POST") {
          posts.push(path);
          if (path.endsWith("/agent/conversations"))
            return response(conversation, 201);
          messages.push(JSON.parse(String(init.body)));
          return response(
            {
              conversation_id: conversation.id,
              turn_id: "turn",
              run_status: "succeeded",
            },
            201,
          );
        }
        if (path.endsWith("/source-chat"))
          return response({ conversation, messages: [], turns: [], runs: [] });
        return response({ items: [], next_cursor: null });
      }),
    );
    return { posts, messages };
  }

  it.each([
    { language: "zh-CN", draft: "  露营灯  ", intentFirst: false },
    { language: "en", draft: "  Camping lanterns  ", intentFirst: true },
  ])(
    "keeps the draft separate from the visible task until first send ($language)",
    async ({ language, draft, intentFirst }) => {
      await i18n.changeLanguage(language);
      const { posts, messages } = mockNewChat();
      renderApp("/app/tenant-a/project-a/chat");
      const input = await screen.findByLabelText(i18n.t("chatWorkbench.input"));
      const user = userEvent.setup();
      const enterDraft = () =>
        fireEvent.change(input, { target: { value: draft } });
      if (!intentFirst) enterDraft();
      for (const kind of intents) {
        const button = intentButton(kind);
        expect(button).toHaveAttribute("aria-pressed", "false");
        await user.click(button);
        expect(button).toHaveAttribute("aria-pressed", "true");
        const task = screen.getByText(guidance(`examples.${kind}.task`));
        expect(task).toHaveAttribute("role", "status");
        expect(task).toBeVisible();
        expect(input).toHaveValue(intentFirst ? "" : draft);
        expect(input).toHaveFocus();
      }
      if (intentFirst) enterDraft();
      expect(intentButton("perception")).toHaveAttribute(
        "aria-pressed",
        "false",
      );
      expect(
        screen.queryByText(guidance("examples.perception.task")),
      ).toBeNull();
      const task = guidance("examples.sources.task");
      expect(screen.getByText(task)).toBeVisible();
      expect(posts).toEqual([]);
      await user.click(
        screen.getByRole("button", { name: i18n.t("chatWorkbench.send") }),
      );
      await waitFor(() => expect(messages).toHaveLength(1));
      expect(posts).toEqual([
        expect.stringMatching(/\/agent\/conversations$/),
        expect.stringMatching(/\/source-chat\/messages$/),
      ]);
      expect(messages).toEqual([
        { content: `${draft.trim()}\n${task}`, attachments: [] },
      ]);
    },
  );

  it("cancels the selected intent and sends only the handwritten draft", async () => {
    const { posts, messages } = mockNewChat();
    renderApp("/app/tenant-a/project-a/chat");
    const input = await screen.findByLabelText("输入任务");
    const user = userEvent.setup();
    const draft = "先整理我的店铺资料";
    await user.click(intentButton("shop"));
    fireEvent.change(input, { target: { value: draft } });
    await user.click(intentButton("shop"));
    expect(intentButton("shop")).toHaveAttribute("aria-pressed", "false");
    expect(screen.queryByText(guidance("examples.shop.task"))).toBeNull();
    expect(input).toHaveValue(draft);
    expect(input).toHaveFocus();
    expect(posts).toEqual([]);
    await user.click(screen.getByRole("button", { name: "发送" }));
    await waitFor(() =>
      expect(messages).toEqual([{ content: draft, attachments: [] }]),
    );
  });

  it.each(["citation", "remove", "new", "plan"])(
    "sends only the current measurement selection with the edited question (%s)",
    async (action) => {
      const citation = {
        ...reference,
        revision_id: "33333333-3333-4333-8333-333333333333",
        citation_index: 2,
      };
      const { messages } = mockNewChat();
      function NewChat() {
        const navigate = useNavigate();
        return (
          <button onClick={() => navigate("/app/tenant-a/project-a/chat")}>
            Start fresh
          </button>
        );
      }
      renderApp(
        {
          pathname: "/app/tenant-a/project-a/chat",
          search: `?measurementPlan=${planId}`,
          state:
            action === "plan"
              ? null
              : {
                  measurementSource: {
                    host: "example.test",
                    reference: citation,
                  },
                },
        },
        <NewChat />,
      );
      const input = await screen.findByLabelText("输入任务");
      await waitFor(() =>
        expect(input).toHaveValue(
          i18n.t(
            action === "plan"
              ? "measurementPlanChat:request"
              : "measurementPlanChat:source",
          ),
        ),
      );
      expect(
        screen.getByText(
          action === "plan" ? "本次测量" : "引用来源：example.test",
        ),
      ).toBeVisible();
      expectNoIntents();
      const user = userEvent.setup();
      await user.clear(input);
      await user.type(input, "我该补充哪些信息？");
      if (action === "remove")
        await user.click(screen.getByRole("button", { name: "移除引用" }));
      if (action === "new") await user.click(screen.getByText("Start fresh"));
      expect(input).toHaveValue("我该补充哪些信息？");
      expect(messages).toHaveLength(0);
      await user.click(screen.getByRole("button", { name: "发送" }));
      await waitFor(() =>
        expect(messages).toEqual([
          {
            content: "我该补充哪些信息？",
            attachments: [],
            ...(action === "citation"
              ? { metadata: { measurement_source: citation } }
              : {}),
            ...(action === "plan"
              ? { metadata: { measurement_plan_id: planId } }
              : {}),
          },
        ]),
      );
    },
  );
  it.each(["plan", "invalid", "mixed"])(
    "handles a measurement-plan handoff without starting a conversation: %s",
    async (reference) => {
      const planId = "11111111-2222-4333-8444-555555555555";
      const requests: Array<{ init?: RequestInit }> = [];
      vi.stubGlobal(
        "fetch",
        vi.fn((request: RequestInfo | URL, init?: RequestInit) => {
          requests.push({ init });
          return Promise.resolve(
            response(
              String(request).includes("/auth/session")
                ? session
                : { items: [], next_cursor: null },
            ),
          );
        }),
      );
      renderApp(
        `/app/tenant-a/project-a/chat?measurementPlan=${reference === "invalid" ? "invalid" : planId}${reference === "mixed" ? `&measurementReport=${planId}` : ""}`,
      );
      const input = await screen.findByLabelText("输入任务");
      await waitFor(() =>
        reference === "plan"
          ? expect(input).toHaveValue(i18n.t("measurementPlanChat:request"))
          : expect(input).toHaveValue(""),
      );
      expect(
        requests.filter(({ init }) => init?.method === "POST"),
      ).toHaveLength(0);
    },
  );

  it.each([
    "unsent",
    "selected-question",
    "selected-assessment",
    "remove-assessment",
    "selected-recommendation",
    "selected-page",
    "remove-report",
    "invalid-question",
    "question-only",
    "invalid-reference",
    "saved-conversation",
  ])(
    "handles a report handoff in the native composer: %s",
    async (destination) => {
      const reportId = "11111111-2222-4333-8444-555555555555";
      const questionTargetId = "66666666-7777-4888-8999-000000000000";
      const conversation = {
        id: "synthetic-conversation",
        title: "Synthetic saved conversation",
        status: "active",
        revision: 1,
        created_at: "2026-09-19T00:00:00Z",
        updated_at: "2026-09-19T00:00:00Z",
      };
      const requests: Array<{ path: string; init?: RequestInit }> = [];
      vi.stubGlobal(
        "fetch",
        vi.fn((request: RequestInfo | URL, init?: RequestInit) => {
          const path = new URL(String(request), "http://localhost").pathname;
          requests.push({ path, init });
          if (path.endsWith("/auth/session"))
            return Promise.resolve(response(session));
          if (path.endsWith(`/agent/conversations/${conversation.id}`))
            return Promise.resolve(
              response({ conversation, messages: [], turns: [], runs: [] }),
            );
          if (init?.method === "POST")
            return Promise.resolve(
              response(
                path.endsWith("/agent/conversations")
                  ? conversation
                  : {
                      conversation_id: conversation.id,
                      turn_id: "synthetic-turn",
                      run_status: "succeeded",
                    },
                201,
              ),
            );
          return Promise.resolve(response({ items: [], next_cursor: null }));
        }),
      );
      function LocationProbe() {
        const { pathname, search } = useLocation();
        return <output data-testid="chat-location">{pathname + search}</output>;
      }
      const chatPath = "/app/tenant-a/project-a/chat";
      const occurrence = ["selected-recommendation", "selected-page"].includes(
        destination,
      );
      const assessment = destination.endsWith("-assessment");
      const correctionId = "ab".repeat(32);
      const remove = destination.startsWith("remove-");
      const params = new URLSearchParams({
        ...(destination !== "question-only" && {
          measurementReport:
            destination === "invalid-reference" ? "invalid" : reportId,
        }),
        ...(destination !== "unsent" && {
          measurementQuestionTarget:
            destination === "invalid-question" ? "invalid" : questionTargetId,
        }),
        ...(occurrence && {
          measurementAttempt: "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee",
          measurementRecommendationKind: "product",
          measurementRecommendationOrder: "3",
        }),
        ...(destination === "selected-page" && {
          measurementCitationIndex: "1",
        }),
        ...(assessment && { measurementCorrection: correctionId }),
      });
      renderApp(
        `${chatPath}${destination === "saved-conversation" ? `/${conversation.id}` : ""}?${params}`,
        <LocationProbe />,
      );
      const input = await screen.findByLabelText("输入任务");
      const valid =
        occurrence ||
        assessment ||
        ["unsent", "selected-question", "remove-report"].includes(destination);
      await waitFor(() => {
        if (valid) {
          const draft = (input as HTMLTextAreaElement).value;
          expect(draft).toContain("？");
          expect(draft).not.toContain(reportId);
          expect(draft).not.toContain(questionTargetId);
          if (assessment) {
            expect(draft).toBe(
              i18n.t("measurementReportChat:draft.assessment"),
            );
            expect(screen.getByText("已选复测结论")).toBeVisible();
          }
          if (destination === "selected-page")
            expect(draft).toContain("改写示例");
        } else {
          expect(input).toHaveValue("");
        }
      });
      expect(
        requests.filter(({ init }) => init?.method === "POST"),
      ).toHaveLength(0);
      expect(
        requests.some(({ path }) => path.includes("measurement-reports")),
      ).toBe(false);
      if (!valid) return;
      expectNoIntents();

      const user = userEvent.setup();
      const edited = assessment ? "还需要核实什么？" : "请解释推荐理由";
      await user.clear(input);
      await user.type(input, edited);
      if (remove)
        await user.click(screen.getByRole("button", { name: "移除引用" }));
      await user.click(screen.getByRole("button", { name: "发送" }));
      await waitFor(() =>
        expect(screen.getByTestId("chat-location")).toHaveTextContent(
          `${chatPath}/${conversation.id}`,
        ),
      );
      expect(screen.getByTestId("chat-location")).not.toHaveTextContent("?");
      const creates = requests.filter(
        ({ path, init }) =>
          path.endsWith("/agent/conversations") && init?.method === "POST",
      );
      const messages = requests.filter(
        ({ path, init }) =>
          path.endsWith("/messages") && init?.method === "POST",
      );
      expect(creates).toHaveLength(1);
      expect(messages).toHaveLength(1);
      const body = JSON.parse(String(messages[0].init?.body));
      expect(body.content).toBe(edited);
      if (remove) expect(body.metadata).toBeUndefined();
      else
        expect(body.metadata).toEqual({
          measurement_report: {
            report_id: reportId,
            ...(destination !== "unsent" && {
              question_target_id: questionTargetId,
            }),
            ...(assessment && { correction_id: correctionId }),
            ...(occurrence && {
              recommendation: {
                attempt_id: "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee",
                kind: "product",
                mention_order: 3,
                ...(destination === "selected-page" && { citation_index: 1 }),
              },
            }),
          },
        });
    },
  );

  it.each([
    ["failed", "这次回复未完成。请刷新查看最新状态，或编辑后发送新消息。"],
    ["cancelled", "这次运行已取消。你可以编辑后发送新消息。"],
  ])(
    "shows a persisted %s turn and its accepted measurement on the root user message",
    async (status, notice) => {
      const conversation = {
        id: "conversation-a",
        title: "对话",
        status: "active",
        revision: 1,
        created_at: "2026-09-19T00:00:00Z",
        updated_at: "2026-09-19T00:00:00Z",
      };
      const fetchMock = vi.fn(
        (request: RequestInfo | URL, _init?: RequestInit) => {
          const path = new URL(String(request), "http://localhost").pathname;
          if (path.endsWith("/auth/session"))
            return Promise.resolve(response(session));
          if (path.endsWith(`/measurement-plans/${planId}`))
            return Promise.resolve(response(plan));
          if (path.endsWith(`/channel-targets/${targetId}`))
            return Promise.resolve(response({ target, attempts: [] }));
          if (path.endsWith("/agent/conversations/conversation-a")) {
            return Promise.resolve(
              response({
                conversation,
                messages: [
                  {
                    id: "message-a",
                    conversation_id: conversation.id,
                    turn_id: "turn-a",
                    role: "user",
                    content: "Help with this task",
                    attachments: [],
                    metadata: {},
                    sequence: 1,
                    created_at: conversation.created_at,
                  },
                ],
                measurement_receipts: [{ run_id: "run-a", ...reference }],
                turns: [
                  {
                    id: "turn-a",
                    conversation_id: conversation.id,
                    root_message_id: "message-a",
                    run_id: "run-a",
                    status,
                  },
                ],
                runs: [
                  {
                    id: "run-a",
                    conversation_id: conversation.id,
                    turn_id: "turn-a",
                    status,
                    capability: { status: "available", runtime: "deno_core" },
                    error: status === "failed" ? { code: "internal" } : null,
                    cancel_version: 0,
                    created_at: conversation.created_at,
                    updated_at: conversation.updated_at,
                  },
                ],
              }),
            );
          }
          if (path.endsWith("/agent/conversations"))
            return Promise.resolve(
              response({ items: [conversation], next_cursor: null }),
            );
          return Promise.resolve(response({ items: [], next_cursor: null }));
        },
      );
      vi.stubGlobal("fetch", fetchMock);
      renderApp("/app/tenant-a/project-a/chat/conversation-a");
      await act(async () => {
        await import("./AgentWorkbenchPage");
      });
      expect(await screen.findByText(notice)).toBeInTheDocument();
      expect(screen.getByText("Help with this task")).toBeInTheDocument();
      const card = await screen.findByRole("region", {
        name: "对话中的测量结果",
      });
      expect(card.closest('[data-testid="message-bubble"]')).toHaveTextContent(
        "Help with this task",
      );
      fireEvent.click(
        await within(card).findByRole("button", { name: "讨论这次测量" }),
      );
      expect(screen.getByLabelText("输入任务")).toHaveValue(
        i18n.t("measurementPlanChat:request", { planId }),
      );
      expect(screen.queryByRole("button", { name: "取消运行" })).toBeNull();
      const before = fetchMock.mock.calls.length;
      await userEvent
        .setup()
        .click(screen.getByRole("button", { name: "重新加载对话" }));
      await waitFor(() =>
        expect(fetchMock.mock.calls.length).toBeGreaterThan(before),
      );
      expect(
        fetchMock.mock.calls.some(
          ([, init]) => (init as RequestInit | undefined)?.method === "POST",
        ),
      ).toBe(false);
      await act(async () => {
        await i18n.changeLanguage("en");
      });
      expect(
        screen.getByText(
          status === "failed"
            ? "This reply did not finish. Refresh for the latest status, or edit and send a new message."
            : "This run was cancelled. You can edit and send a new message.",
        ),
      ).toBeInTheDocument();
    },
  );

  it.each(["queued", "running"])(
    "keeps the native cancel action for a persisted %s run",
    async (status) => {
      const conversation = {
        id: "conversation-a",
        title: "对话",
        status: "active",
        revision: 1,
        created_at: "2026-09-19T00:00:00Z",
        updated_at: "2026-09-19T00:00:00Z",
      };
      let cancelled = false;
      const requests: Array<{ path: string; method?: string }> = [];
      vi.stubGlobal(
        "fetch",
        vi.fn((request: RequestInfo | URL, init?: RequestInit) => {
          const path = new URL(String(request), "http://localhost").pathname;
          requests.push({ path, method: init?.method });
          if (path.endsWith("/auth/session"))
            return Promise.resolve(response(session));
          if (path.endsWith("/agent/turns/turn-a/cancel")) {
            cancelled = true;
            return Promise.resolve(response({ status: "cancelled" }));
          }
          if (path.endsWith("/agent/conversations/conversation-a"))
            return Promise.resolve(
              response({
                conversation,
                messages: [],
                turns: [],
                runs: [
                  {
                    id: "run-a",
                    conversation_id: conversation.id,
                    turn_id: "turn-a",
                    status: cancelled ? "cancelled" : status,
                    capability: { status: "available", runtime: "deno_core" },
                    cancel_version: 0,
                    created_at: conversation.created_at,
                    updated_at: conversation.updated_at,
                  },
                ],
              }),
            );
          return Promise.resolve(
            response({ items: [conversation], next_cursor: null }),
          );
        }),
      );
      renderApp("/app/tenant-a/project-a/chat/conversation-a");
      expect(
        await screen.findByText(status === "queued" ? "等待运行" : "正在运行"),
      ).toBeInTheDocument();
      expect(
        screen.getByRole("button", { name: "取消运行" }),
      ).toBeInTheDocument();
      await userEvent
        .setup()
        .click(screen.getByRole("button", { name: "取消运行" }));
      await waitFor(() =>
        expect(screen.queryByRole("button", { name: "取消运行" })).toBeNull(),
      );
      expect(
        requests.filter(
          ({ path, method }) =>
            path.endsWith("/agent/turns/turn-a/cancel") && method === "POST",
        ),
      ).toHaveLength(1);
    },
  );

  it("reconciles a local accepted turn with its later persisted failure", async () => {
    const conversation = {
      id: "conversation-a",
      title: "对话",
      status: "active",
      revision: 1,
      created_at: "2026-09-19T00:00:00Z",
      updated_at: "2026-09-19T00:00:00Z",
    };
    let terminal = false;
    let stream:
      | { onmessage?: (event: { data: string; lastEventId: string }) => void }
      | undefined;
    vi.stubGlobal(
      "EventSource",
      class {
        onmessage?: (event: { data: string; lastEventId: string }) => void;
        constructor() {
          stream = this;
        }
        close() {}
      },
    );
    const fetchMock = vi.fn(
      (request: RequestInfo | URL, init?: RequestInit) => {
        const path = new URL(String(request), "http://localhost").pathname;
        if (path.endsWith("/auth/session"))
          return Promise.resolve(response(session));
        if (init?.method === "POST")
          return Promise.resolve(
            response({
              conversation_id: conversation.id,
              turn_id: "turn-a",
              run_id: "run-a",
              run_status: "queued",
              status: "accepted",
              events_url: "/events",
            }),
          );
        if (path.endsWith("/agent/conversations/conversation-a"))
          return Promise.resolve(
            response({
              conversation,
              messages: terminal
                ? [
                    {
                      id: "message-a",
                      conversation_id: conversation.id,
                      turn_id: "turn-a",
                      role: "user",
                      content: "One request",
                      attachments: [],
                      metadata: {},
                      sequence: 1,
                      created_at: conversation.created_at,
                    },
                  ]
                : [],
              turns: [],
              runs: terminal
                ? [
                    {
                      id: "run-a",
                      conversation_id: conversation.id,
                      turn_id: "turn-a",
                      status: "failed",
                      capability: { status: "available", runtime: "deno_core" },
                      error: { code: "internal" },
                      cancel_version: 0,
                      created_at: conversation.created_at,
                      updated_at: conversation.updated_at,
                    },
                  ]
                : [],
            }),
          );
        return Promise.resolve(
          response({ items: [conversation], next_cursor: null }),
        );
      },
    );
    vi.stubGlobal("fetch", fetchMock);
    renderApp("/app/tenant-a/project-a/chat/conversation-a");
    const user = userEvent.setup();
    await user.type(await screen.findByLabelText("输入任务"), "One request");
    await user.click(screen.getByRole("button", { name: "发送" }));
    expect(
      await screen.findByRole("button", { name: "取消运行" }),
    ).toBeInTheDocument();
    terminal = true;
    await act(async () => {
      stream?.onmessage?.({ data: "{}", lastEventId: "1" });
    });
    expect(
      await screen.findByText(
        "这次回复未完成。请刷新查看最新状态，或编辑后发送新消息。",
      ),
    ).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "取消运行" })).toBeNull(),
    );
    await user.type(screen.getByLabelText("输入任务"), "Next message");
    expect(screen.getByRole("button", { name: "发送" })).toBeEnabled();
    expect(
      fetchMock.mock.calls.filter(
        ([, init]) => (init as RequestInit | undefined)?.method === "POST",
      ),
    ).toHaveLength(1);
  });

  it.each([3, 0, -1, "3", null])(
    "shows an omission notice only for a valid latest assistant count (%s)",
    async (count) => {
      const conversation = {
        id: "conversation-a",
        title: "历史范围",
        status: "active",
        revision: 1,
        created_at: "2026-09-19T00:00:00Z",
        updated_at: "2026-09-19T00:00:00Z",
      };
      vi.stubGlobal(
        "fetch",
        vi.fn((request: RequestInfo | URL) => {
          const path = new URL(String(request), "http://localhost").pathname;
          if (path.endsWith("/auth/session"))
            return Promise.resolve(response(session));
          if (path.endsWith("/agent/conversations/conversation-a")) {
            return Promise.resolve(
              response({
                conversation,
                messages: [
                  {
                    id: "answer-old",
                    conversation_id: conversation.id,
                    turn_id: "turn-old",
                    role: "assistant",
                    content: "Earlier answer",
                    sequence: 1,
                    metadata: { history_omitted_turns: 9 },
                    created_at: conversation.created_at,
                  },
                  {
                    id: "answer-new",
                    conversation_id: conversation.id,
                    turn_id: "turn-new",
                    role: "assistant",
                    content: "Latest answer",
                    sequence: 2,
                    metadata: { history_omitted_turns: count },
                    created_at: conversation.created_at,
                  },
                ],
                turns: [],
                runs: [],
              }),
            );
          }
          if (path.endsWith("/agent/conversations")) {
            return Promise.resolve(
              response({ items: [conversation], next_cursor: null }),
            );
          }
          return Promise.resolve(response({ items: [], next_cursor: null }));
        }),
      );
      renderApp("/app/tenant-a/project-a/chat/conversation-a");
      await screen.findByTestId("memeloop-agent-chat");
      if (count === 3) {
        expect(screen.getByLabelText("历史上下文范围")).toHaveTextContent(
          "3 轮已完成对话",
        );
      } else {
        expect(screen.queryByLabelText("历史上下文范围")).toBeNull();
      }
    },
  );

  it("makes P00 the first/default project destination and renders an honest empty state", async () => {
    const fetchMock = vi.fn(
      (request: RequestInfo | URL, _init?: RequestInit) => {
        const url = new URL(String(request), "http://localhost");
        if (url.pathname.endsWith("/auth/session")) {
          return Promise.resolve(response(session));
        }
        if (url.pathname.endsWith("/projects")) {
          return Promise.resolve(response({ items: [], next_cursor: null }));
        }
        if (url.pathname.endsWith("/agent/conversations")) {
          return Promise.resolve(response({ items: [], next_cursor: null }));
        }
        return Promise.resolve(response({}));
      },
    );
    vi.stubGlobal("fetch", fetchMock);

    renderApp("/app/tenant-a/project-a");

    expect(
      await screen.findByTestId("agent-workbench-page"),
    ).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "AI 工作台" })).toHaveAttribute(
      "href",
      "/app/tenant-a/project-a/chat",
    );
    expect(
      screen.getByRole("heading", {
        name: "客户问 AI 时，会推荐你的产品或店铺吗？",
      }),
    ).toBeInTheDocument();
    expect(screen.getByLabelText("输入任务")).toHaveAttribute(
      "placeholder",
      "输入你的产品、店铺或想测量的问题…",
    );
    expect(
      screen.queryByRole("button", { name: "新建对话" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /^新建$/ }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("complementary", { name: "AI 对话列表" }),
    ).not.toBeInTheDocument();
    expect(
      fetchMock.mock.calls.filter(
        ([, options]) =>
          (options as RequestInit | undefined)?.method === "POST",
      ),
    ).toHaveLength(0);
  });

  it("rehearses an improvement in place and keeps the unsent conversation intact", async () => {
    const user = userEvent.setup();
    const requests: string[] = [];
    vi.stubGlobal(
      "fetch",
      async (request: RequestInfo | URL, init?: RequestInit) => {
        const { pathname } = new URL(String(request), "http://localhost");
        if (
          pathname === "/__lab/run" ||
          (init?.method && init.method !== "GET")
        )
          requests.push(pathname);
        if (pathname.endsWith("/auth/session")) return response(session);
        if (
          pathname.endsWith("/projects") ||
          pathname.endsWith("/agent/conversations")
        )
          return response({ items: [], next_cursor: null });
        return response({});
      },
    );
    renderApp("/app/tenant-a/project-a/chat");
    const input = await screen.findByLabelText("输入任务");
    fireEvent.change(input, { target: { value: "顾客能搜到我的店吗？" } });
    const open = screen.getByRole("button", { name: "用样例试一次复测" });
    open.focus();
    await user.keyboard("{Enter}");
    const page = await screen.findByLabelText("官网介绍");
    await user.click(page);
    const surface = await screen.findByRole("dialog");
    const dialog = within(surface);
    expect(dialog.getByLabelText("官网介绍")).toBe(page);
    expect(page).toHaveFocus();
    const files = [new File(["sample"], "sample.png", { type: "image/png" })];
    fireEvent.paste(page, { clipboardData: { files } });
    fireEvent.drop(page, { dataTransfer: { files } });
    await user.click(
      await dialog.findByRole("button", { name: "补齐两页并复测" }),
    );
    expect(await dialog.findByText("+66.7 个百分点")).toBeVisible();
    expect(dialog.getByRole("heading", { name: "演练结果" })).toHaveFocus();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(surface).not.toBeInTheDocument());
    expect(screen.getByLabelText("输入任务")).toHaveValue(
      "顾客能搜到我的店吗？",
    );
    expect(screen.queryByText(/sample\.png/)).toBeNull();
    await user.click(screen.getByRole("button", { name: "用样例试一次复测" }));
    const listing = await screen.findByLabelText("第三方目录");
    await user.click(listing);
    const again = within(await screen.findByRole("dialog"));
    expect(again.getByLabelText("第三方目录")).toHaveFocus();
    expect(
      await again.findAllByRole("button", { name: "补入缺少的事实" }),
    ).toHaveLength(2);
    await user.click(again.getByRole("button", { name: "返回对话" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const composer = screen.getByLabelText("输入任务");
    expect(composer).toHaveValue("顾客能搜到我的店吗？");
    expect(requests).toEqual([]);
    fireEvent.paste(composer, { clipboardData: { files } });
    expect(await screen.findByText("sample.png · 等待上传")).toBeVisible();
  });

  it("renders the MemeLoop chat shell and retains a missing-runtime notice", async () => {
    const fetchMock = vi.fn((request: RequestInfo | URL) => {
      const url = new URL(String(request), "http://localhost");
      if (url.pathname.endsWith("/auth/session")) {
        return Promise.resolve(response(session));
      }
      if (url.pathname.endsWith("/projects")) {
        return Promise.resolve(response({ items: [], next_cursor: null }));
      }
      if (url.pathname.endsWith("/agent/conversations/conversation-a")) {
        return Promise.resolve(
          response({
            conversation: {
              id: "conversation-a",
              title: "检查运行时",
              status: "active",
              revision: 1,
              created_at: "2026-09-19T00:00:00Z",
              updated_at: "2026-09-19T00:00:00Z",
            },
            messages: [],
            turns: [
              {
                id: "turn-a",
                conversation_id: "conversation-a",
                root_message_id: "message-a",
                status: "failed",
                cancel_version: 0,
                created_at: "2026-09-19T00:00:00Z",
                updated_at: "2026-09-19T00:00:00Z",
              },
            ],
            runs: [
              {
                id: "run-a",
                conversation_id: "conversation-a",
                turn_id: "turn-a",
                status: "failed",
                capability: {
                  status: "missing",
                  runtime: "deno_core",
                  reason: "embedded JavaScript runtime is not configured",
                },
                cancel_version: 0,
                created_at: "2026-09-19T00:00:00Z",
                updated_at: "2026-09-19T00:00:00Z",
              },
            ],
          }),
        );
      }
      if (url.pathname.endsWith("/agent/conversations")) {
        return Promise.resolve(
          response({
            items: [
              {
                id: "conversation-a",
                title: "检查运行时",
                status: "active",
                revision: 1,
                created_at: "2026-09-19T00:00:00Z",
                updated_at: "2026-09-19T00:00:00Z",
              },
            ],
            next_cursor: null,
          }),
        );
      }
      return Promise.resolve(response({}));
    });
    vi.stubGlobal("fetch", fetchMock);

    renderApp("/app/tenant-a/project-a/chat/conversation-a");

    expect(
      await screen.findByTestId("memeloop-agent-chat"),
    ).toBeInTheDocument();
    expect(
      screen.getByText("AI 服务未启用，请联系管理员完成配置。"),
    ).toBeInTheDocument();
    expect(
      screen.getByText("客户问 AI 时，会推荐你的产品或店铺吗？"),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "添加文件" }),
    ).toBeInTheDocument();
    expect(screen.getByLabelText("输入任务")).toBeInTheDocument();
    expect(screen.getByText(guidance("hint"))).toBeInTheDocument();
    await act(async () => {
      await i18n.changeLanguage("en");
    });
    expect(
      screen.getByText("Tell AI what you want to do, or add files."),
    ).toBeInTheDocument();
    expect(screen.getByLabelText("Enter a task")).toHaveAttribute(
      "placeholder",
      "Enter your product, store, or a question to measure…",
    );
    expect(
      screen.getByText(
        "AI service is not enabled. Contact your administrator to set it up.",
      ),
    ).toBeInTheDocument();
  });

  it.each(["conversation", "message"])(
    "creates the conversation only on first send and retains keys/input after %s failure",
    async (failure) => {
      const requests: Array<{ path: string; init?: RequestInit }> = [];
      let failed = false;
      const conversation = {
        id: "first-conversation",
        title: null,
        status: "active",
        revision: 1,
        created_at: "2026-09-19T00:00:00Z",
        updated_at: "2026-09-19T00:00:00Z",
      };
      vi.stubGlobal(
        "fetch",
        vi.fn((request: RequestInfo | URL, init?: RequestInit) => {
          const path = new URL(String(request), "http://localhost").pathname;
          requests.push({ path, init });
          if (path.endsWith("/auth/session"))
            return Promise.resolve(response(session));
          if (init?.method === "POST") {
            const isCreate = path.endsWith("/agent/conversations");
            if (
              !failed &&
              ((failure === "conversation" && isCreate) ||
                (failure === "message" && !isCreate))
            ) {
              failed = true;
              return Promise.resolve(
                response({ error: { code: "unavailable" } }, 503),
              );
            }
            return Promise.resolve(
              response(
                isCreate
                  ? conversation
                  : {
                      conversation_id: conversation.id,
                      turn_id: "turn-first",
                      run_status: "succeeded",
                    },
                201,
              ),
            );
          }
          if (path.endsWith(`/agent/conversations/${conversation.id}`))
            return Promise.resolve(
              response({
                conversation,
                messages: [],
                turns: [],
                runs: [],
              }),
            );
          return Promise.resolve(response({ items: [], next_cursor: null }));
        }),
      );
      renderApp("/app/tenant-a/project-a/chat");
      const input = await screen.findByLabelText("输入任务");
      expect(
        requests.filter(({ init }) => init?.method === "POST"),
      ).toHaveLength(0);
      const user = userEvent.setup();
      await user.type(input, "先整理我的产品资料");
      const send = screen.getByRole("button", { name: "发送" });
      fireEvent.click(send);
      fireEvent.click(send);
      await screen.findByText(/操作未完成。请稍后重试/);
      expect(screen.getByLabelText("输入任务")).toHaveValue(
        "先整理我的产品资料",
      );
      await user.click(screen.getByRole("button", { name: "发送" }));
      await waitFor(() =>
        expect(
          requests.some(
            ({ path, init }) =>
              path.endsWith("/agent/conversations/first-conversation") &&
              init?.method !== "POST",
          ),
        ).toBe(true),
      );
      const creates = requests.filter(
        ({ path, init }) =>
          path.endsWith("/agent/conversations") && init?.method === "POST",
      );
      const messages = requests.filter(
        ({ path, init }) =>
          path.endsWith("/messages") && init?.method === "POST",
      );
      expect(creates).toHaveLength(failure === "conversation" ? 2 : 1);
      expect(messages).toHaveLength(failure === "message" ? 2 : 1);
      const retried = failure === "conversation" ? creates : messages;
      expect(new Headers(retried[0].init?.headers).get("Idempotency-Key")).toBe(
        new Headers(retried[1].init?.headers).get("Idempotency-Key"),
      );
      expect(JSON.parse(String(messages.at(-1)?.init?.body)).content).toBe(
        "先整理我的产品资料",
      );
      expect(
        await screen.findByRole("heading", { name: /新对话 · 2026年9月19日/ }),
      ).toBeInTheDocument();
      await act(async () => {
        await i18n.changeLanguage("en");
      });
      expect(
        screen.getByRole("heading", {
          name: /New conversation · Sep 19, 2026/,
        }),
      ).toBeInTheDocument();
    },
  );

  it("keeps verified attachments after a partial failure, retries only the failed file, and submits references", async () => {
    const bytes = new Uint8Array([1, 2]);
    vi.stubGlobal("crypto", {
      subtle: {
        digest: vi.fn().mockResolvedValue(new Uint8Array(32).fill(0xab)),
      },
      randomUUID: (() => {
        let index = 0;
        return () => `uuid-${++index}`;
      })(),
    });
    const detail = {
      conversation: {
        id: "conversation-a",
        title: "附件任务",
        status: "active",
        revision: 1,
        created_at: "2026-09-19T00:00:00Z",
        updated_at: "2026-09-19T00:00:00Z",
      },
      messages: [],
      turns: [],
      runs: [],
    };
    let failedOnce = false;
    let messageFailedOnce = false;
    const requests: Array<{ url: string; init?: RequestInit }> = [];
    const fetchMock = vi.fn(
      (request: RequestInfo | URL, init?: RequestInit) => {
        const url = String(request);
        requests.push({ url, init });
        if (url.endsWith("/auth/session"))
          return Promise.resolve(response(session));
        if (url.includes("/projects?"))
          return Promise.resolve(response({ items: [], next_cursor: null }));
        if (url.includes("/agent/conversations/conversation-a/messages")) {
          if (!messageFailedOnce) {
            messageFailedOnce = true;
            return Promise.resolve(
              response({ code: "temporarily_unavailable" }, 503),
            );
          }
          return Promise.resolve(
            response({
              status: "accepted",
              conversation_id: "conversation-a",
              message_id: "message-a",
              turn_id: "turn-a",
              run_id: "run-a",
              events_url: "/events",
              run_status: "failed",
              error: { code: "capability_missing" },
            }),
          );
        }
        if (url.includes("/agent/conversations/conversation-a?"))
          return Promise.resolve(response(detail));
        if (url.includes("/agent/conversations?"))
          return Promise.resolve(
            response(
              init?.method === "POST"
                ? detail.conversation
                : { items: [], next_cursor: null },
            ),
          );
        if (
          url.includes("/agent/attachments/upload-sessions/") &&
          url.includes("/content?")
        ) {
          if (url.includes("/session-second/") && !failedOnce) {
            failedOnce = true;
            return Promise.resolve(response({ code: "upload_failed" }, 503));
          }
          return Promise.resolve(response({ upload_session_id: "uploaded" }));
        }
        if (
          url.includes("/agent/attachments/upload-sessions/") &&
          url.includes("/complete?")
        ) {
          const first = url.includes("/session-first/");
          return Promise.resolve(
            response({
              attachment_id: first ? "attachment-first" : "attachment-second",
              object_id: first ? "object-first" : "object-second",
              filename: first ? "first.txt" : "second.txt",
              media_type: "text/plain",
              size_bytes: 2,
              sha256: "ab".repeat(32),
              object_version: "1",
            }),
          );
        }
        if (url.includes("/agent/attachments/upload-sessions?")) {
          const body = JSON.parse(String(init?.body)) as { filename: string };
          return Promise.resolve(
            response(
              {
                upload_session_id:
                  body.filename === "first.txt"
                    ? "session-first"
                    : "session-second",
              },
              201,
            ),
          );
        }
        return Promise.resolve(response({}));
      },
    );
    vi.stubGlobal("fetch", fetchMock);
    renderApp("/app/tenant-a/project-a/chat");
    await screen.findByTestId("memeloop-agent-chat");
    expect(requests.filter(({ init }) => init?.method === "POST")).toHaveLength(
      0,
    );
    const fileInput = screen.getByTestId("agent-multi-file-input");
    const first = new File([bytes], "first.txt", { type: "text/plain" });
    const second = new File([bytes], "second.txt", { type: "text/plain" });
    for (const file of [first, second]) {
      Object.defineProperty(file, "arrayBuffer", {
        value: () => Promise.resolve(bytes.buffer),
      });
    }
    fireEvent.change(fileInput, { target: { files: [first, second] } });
    expect(
      screen.getByText(
        "上传的文件可在对话中使用。需要加入企业知识时，请告诉 AI。",
      ),
    ).toBeInTheDocument();
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "仅发送附件" }));
    expect(await screen.findByText(/部分附件上传失败/)).toBeInTheDocument();
    expect(
      screen.getByText(/first.txt · 已上传，可在对话中使用/),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "重试 second.txt" }),
    ).toBeInTheDocument();
    expect(
      requests.filter(({ url }) => url.includes("/messages?")),
    ).toHaveLength(0);

    await user.click(screen.getByRole("button", { name: "重试 second.txt" }));
    await screen.findByText(/second.txt · 已上传，可在对话中使用/);
    await act(async () => {
      await i18n.changeLanguage("en");
    });
    expect(
      screen.getByText(/first.txt · Uploaded · ready to use in chat/),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/second.txt · Uploaded · ready to use in chat/),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Some attachments failed to upload/),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        "Uploaded files can be used in chat. Ask AI to add them to company knowledge when needed.",
      ),
    ).toBeInTheDocument();
    await act(async () => {
      await i18n.changeLanguage("zh-CN");
    });
    await user.click(screen.getByRole("button", { name: "仅发送附件" }));
    await waitFor(() =>
      expect(
        requests.filter(({ url }) => url.includes("/messages?")),
      ).toHaveLength(1),
    );
    expect(await screen.findByText(/消息发送未完成/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "仅发送附件" }));
    await waitFor(() =>
      expect(
        requests.filter(({ url }) => url.includes("/messages?")),
      ).toHaveLength(2),
    );
    const messages = requests.filter(({ url }) => url.includes("/messages?"));
    expect(new Headers(messages[0].init?.headers).get("Idempotency-Key")).toBe(
      new Headers(messages[1].init?.headers).get("Idempotency-Key"),
    );
    const message = messages[1];
    expect(JSON.parse(String(message.init?.body))).toEqual({
      content: "",
      attachments: [
        expect.objectContaining({ attachment_id: "attachment-first" }),
        expect.objectContaining({ attachment_id: "attachment-second" }),
      ],
    });
    expect(
      requests.filter(({ url }) => url.includes("/session-first/content?")),
    ).toHaveLength(1);
    expect(
      requests.filter(({ url }) => url.includes("/session-second/content?")),
    ).toHaveLength(2);
    expect(requests.some(({ url }) => url.includes("/knowledge/"))).toBe(false);
    expect(
      requests.filter(
        ({ url, init }) =>
          url.includes("/agent/conversations?") && init?.method === "POST",
      ),
    ).toHaveLength(1);
  });
});
