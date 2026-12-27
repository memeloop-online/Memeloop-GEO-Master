import { afterEach, expect, it, vi } from "vitest";
import {
  cleanup,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import * as questions from "../api/questions";
import { MeasurementQuestionSource } from "./MeasurementQuestionSource";
import { useMeasuredQuestions } from "./useMeasuredQuestions";
import { ObservedQueries } from "./ObservedQueries";
import i18n from "../i18n";

vi.mock("../auth/AuthProvider", () => ({
  useAuth: () => ({
    session: { user: { id: "user" }, operator: { id: "operator" } },
  }),
}));

afterEach(async () => {
  cleanup();
  vi.restoreAllMocks();
  await i18n.changeLanguage("zh-CN");
});

const scope = { tenantId: "tenant", projectId: "project" };
function binding(id: string, version = "v1") {
  return {
    purpose: "optimization" as const,
    split_policy_version: "v1",
    reference: {
      question_set_id: "set",
      question_set_version_id: version,
      question_id: `question-${id}`,
      question_revision_id: id,
    },
  };
}

it("labels identical wording by the measured revision and shares the version lookup", async () => {
  const client = new QueryClient();
  const load = vi
    .spyOn(questions, "getQuestionSetVersion")
    .mockImplementation(async (_tenant, _project, _set, version) => ({
      id: version,
      name: "Examples",
      question_set_id: "set",
      revision: 1,
      question_count: 2,
      optimization_count: 2,
      evaluation_count: 0,
      parent_version_id: null,
      split_policy_version: "v1",
      created_at: "2026-10-01",
      content_hash: "example",
      questions: (
        ["generated", "user_provided"] as const
      ).map<questions.QuestionRevision>((kind, index) => ({
        id: String(index),
        question_id: `question-${index}`,
        purpose: "optimization",
        text: "Which light?",
        source: { kind: version === "v1" ? kind : "faq" },
        split_policy_version: "v1",
        weight: 1,
        intent: "compare",
        product_refs: [],
        market: "US",
        language: "en",
      })),
    }));
  const show = (version: string) => (
    <QueryClientProvider client={client}>
      <MeasurementQuestionSource {...scope} binding={binding("0", version)} />
      <MeasurementQuestionSource {...scope} binding={binding("1", version)} />
      <MeasurementQuestionSource
        {...scope}
        binding={binding("missing", version)}
      />
    </QueryClientProvider>
  );
  const view = render(show("v1"));
  expect(await screen.findByText("AI 预测问题")).toBeVisible();
  expect(await screen.findByText("用户原问")).toBeVisible();
  expect(load).toHaveBeenCalledExactlyOnceWith(
    "tenant",
    "project",
    "set",
    "v1",
  );
  view.rerender(show("v2"));
  expect(screen.queryByText("AI 预测问题")).toBeNull();
  await waitFor(() => expect(screen.getAllByText("常见问题")).toHaveLength(2));
  view.rerender(show("v1"));
  expect(screen.getByText("用户原问")).toBeVisible();
  expect(load).toHaveBeenCalledTimes(2);
  const refs = [binding("0"), binding("1"), binding("0", "v2")];
  const { result } = renderHook(
    () => useMeasuredQuestions("tenant", "project", refs),
    {
      wrapper: ({ children }) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      ),
    },
  );
  expect(refs.map((ref) => result.current(ref)?.source.kind)).toEqual([
    "generated",
    "user_provided",
    "faq",
  ]);
  const unrelated = binding("0");
  unrelated.reference.question_id = "other";
  expect(result.current(unrelated)).toBeUndefined();
  expect(load).toHaveBeenCalledTimes(2);
});

it("loads each version once and keeps failed lookups separate", async () => {
  const load = vi
    .spyOn(questions, "getQuestionSetVersion")
    .mockRejectedValue(new Error("offline"));
  const client = new QueryClient();
  const refs = [binding("0"), binding("1"), binding("0", "v2")];
  const { result } = renderHook(
    () => useMeasuredQuestions("tenant", "project", refs),
    {
      wrapper: ({ children }) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      ),
    },
  );
  await waitFor(() => expect(client.isFetching()).toBe(0));
  expect(load).toHaveBeenCalledTimes(2);
  expect(result.current(refs[0])).toBeUndefined();
});

it("keeps inactive, evaluation and ad-hoc rows independent of question set reads", () => {
  const load = vi.spyOn(questions, "getQuestionSetVersion");
  const { container } = render(
    <QueryClientProvider client={new QueryClient()}>
      <MeasurementQuestionSource
        {...scope}
        binding={binding("0")}
        active={false}
      />
      <MeasurementQuestionSource
        {...scope}
        binding={{ ...binding("1"), purpose: "frozen_evaluation" }}
      />
      <MeasurementQuestionSource {...scope} />
      <ObservedQueries queries={["term", { path: "input" }]} />
      <ObservedQueries queries={[" "]} />
    </QueryClientProvider>,
  );
  expect(container).toBeEmptyDOMElement();
  expect(load).not.toHaveBeenCalled();
});
