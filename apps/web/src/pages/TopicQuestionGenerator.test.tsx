import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { FluentProvider, webLightTheme } from "@fluentui/react-components";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { TopicQuestionGenerator } from "./TopicQuestionGenerator";
import { createAgentConversation, postAgentMessage } from "../api/agent";
import i18n from "../i18n";

vi.mock("../api/agent", () => ({
  createAgentConversation: vi.fn(),
  postAgentMessage: vi.fn(),
}));
vi.mock("../api/projects", () => ({
  useProjectQuery: () => ({
    data: { settings: { market: "GB", language: "en" } },
  }),
}));

function Destination() {
  return <output data-testid="destination">{useLocation().pathname}</output>;
}

function renderGenerator(canWrite = true) {
  return render(
    <FluentProvider theme={webLightTheme}>
      <MemoryRouter initialEntries={["/app/tenant-1/project-1/measurement"]}>
        <Routes>
          <Route
            path="/app/:tenantId/:projectId/measurement"
            element={
              <TopicQuestionGenerator
                tenantId="tenant-1"
                projectId="project-1"
                canWrite={canWrite}
              />
            }
          />
          <Route
            path="/app/:tenantId/:projectId/chat/:conversationId"
            element={<Destination />}
          />
        </Routes>
      </MemoryRouter>
    </FluentProvider>,
  );
}

beforeEach(() => {
  vi.mocked(createAgentConversation).mockResolvedValue({
    id: "conversation-1",
  } as Awaited<ReturnType<typeof createAgentConversation>>);
  vi.mocked(postAgentMessage).mockResolvedValue({
    status: "accepted",
    conversation_id: "conversation-1",
  } as Awaited<ReturnType<typeof postAgentMessage>>);
});

afterEach(async () => {
  cleanup();
  vi.resetAllMocks();
  await i18n.changeLanguage("zh-CN");
});

describe("topic candidate-question entry", () => {
  it.each([
    [
      "zh-CN",
      '请测量"储能 & 光伏"的推荐情况',
      '请根据话题生成并保存一组用户可能会问的问题。\n话题：请测量"储能 & 光伏"的推荐情况\n目标市场：GB\n问题语言：en',
    ],
    [
      "en",
      'Please measure recommendations for "solar & storage"',
      'Generate and save a set of questions people might ask about this topic.\nTopic: Please measure recommendations for "solar & storage"\nTarget market: GB\nQuestion language: en',
    ],
  ])(
    "sends only the natural task, original measurement request and project defaults (%s)",
    async (language, topic, expected) => {
      await i18n.changeLanguage(language);
      const user = userEvent.setup();
      renderGenerator();
      await user.type(
        screen.getByRole("textbox", {
          name: i18n.t("topic", { ns: "topicQuestions" }),
        }),
        topic,
      );
      await user.click(
        screen.getByRole("button", {
          name: i18n.t("submit", { ns: "topicQuestions" }),
        }),
      );
      await screen.findByTestId("destination");
      expect(vi.mocked(postAgentMessage).mock.calls[0][3]).toEqual({
        content: expected,
      });
    },
  );

  it("uses the chosen market and language and opens only the accepted conversation", async () => {
    const user = userEvent.setup();
    renderGenerator();
    expect(createAgentConversation).not.toHaveBeenCalled();
    await user.type(screen.getByRole("textbox", { name: "话题" }), "家庭储能");
    await user.click(screen.getByText("市场与语言（可选）"));
    await user.type(screen.getByRole("textbox", { name: "目标市场" }), "日本");
    await user.type(screen.getByRole("textbox", { name: "问题语言" }), "日语");
    await user.click(screen.getByRole("button", { name: "生成问题" }));
    expect(await screen.findByTestId("destination")).toHaveTextContent(
      "/app/tenant-1/project-1/chat/conversation-1",
    );
    expect(createAgentConversation).toHaveBeenCalledWith(
      "tenant-1",
      "project-1",
      {},
      expect.any(String),
    );
    expect(postAgentMessage).toHaveBeenCalledWith(
      "tenant-1",
      "project-1",
      "conversation-1",
      {
        content: expect.stringContaining(
          "话题：家庭储能\n目标市场：日本\n问题语言：日语",
        ),
      },
      expect.any(String),
    );
  });

  it("retries an uncertain message with the same conversation and message keys", async () => {
    vi.mocked(postAgentMessage).mockRejectedValueOnce(new Error("offline"));
    const user = userEvent.setup();
    renderGenerator();
    await user.type(screen.getByRole("textbox", { name: "话题" }), "储能");
    await user.click(screen.getByRole("button", { name: "生成问题" }));
    await screen.findByRole("button", { name: "重试" });
    expect(screen.getByRole("textbox", { name: "话题" })).toHaveValue("储能");
    expect(screen.getByRole("textbox", { name: "话题" })).toBeEnabled();
    await user.click(screen.getByRole("button", { name: "重试" }));
    expect(await screen.findByTestId("destination")).toHaveTextContent(
      "/chat/conversation-1",
    );
    expect(createAgentConversation).toHaveBeenCalledTimes(1);
    expect(postAgentMessage).toHaveBeenCalledTimes(2);
    expect(vi.mocked(postAgentMessage).mock.calls[1]).toEqual(
      vi.mocked(postAgentMessage).mock.calls[0],
    );
  });

  it("starts a fresh conversation with new keys when the topic changes after failure", async () => {
    vi.mocked(postAgentMessage).mockRejectedValueOnce(new Error("offline"));
    const user = userEvent.setup();
    renderGenerator();
    const topic = screen.getByRole("textbox", { name: "话题" });
    await user.type(topic, "储能");
    await user.click(screen.getByRole("button", { name: "生成问题" }));
    await screen.findByText("发送结果尚未确认，请重试或修改话题。");

    vi.mocked(createAgentConversation).mockResolvedValueOnce({
      id: "conversation-2",
    } as Awaited<ReturnType<typeof createAgentConversation>>);
    await user.clear(topic);
    await user.type(topic, "户外照明");
    expect(screen.queryByText(/发送结果尚未确认/)).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "生成问题" }));
    expect(await screen.findByTestId("destination")).toHaveTextContent(
      "/chat/conversation-2",
    );
    const conversations = vi.mocked(createAgentConversation).mock.calls;
    const messages = vi.mocked(postAgentMessage).mock.calls;
    expect(conversations[1][3]).not.toBe(conversations[0][3]);
    expect(messages[1][4]).not.toBe(messages[0][4]);
    expect(messages[1][2]).toBe("conversation-2");
    expect(messages[1][3].content).toContain("话题：户外照明\n");
    expect(messages[1][3].content).not.toContain("储能");
  });

  it("reuses creation key after an uncertain conversation response without claiming generation", async () => {
    vi.mocked(createAgentConversation).mockRejectedValueOnce(
      new Error("offline"),
    );
    const user = userEvent.setup();
    renderGenerator();
    await user.type(screen.getByRole("textbox", { name: "话题" }), "电池");
    await user.click(screen.getByRole("button", { name: "生成问题" }));
    await screen.findByRole("button", { name: "重试" });
    expect(screen.queryByText(/已生成|已保存/)).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "重试" }));
    await waitFor(() =>
      expect(createAgentConversation).toHaveBeenCalledTimes(2),
    );
    expect(vi.mocked(createAgentConversation).mock.calls[1]).toEqual(
      vi.mocked(createAgentConversation).mock.calls[0],
    );
  });

  it("does not allow a read-only member to create a conversation", () => {
    renderGenerator(false);
    expect(screen.getByText("你可以查看已有问题。")).toBeInTheDocument();
    expect(screen.queryByRole("textbox", { name: "话题" })).toBeNull();
    expect(createAgentConversation).not.toHaveBeenCalled();
  });
});
